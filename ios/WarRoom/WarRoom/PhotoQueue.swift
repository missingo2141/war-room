import Foundation
import Observation
import UIKit
import SwiftUI
import PhotosUI

struct PendingPhoto: Codable, Identifiable {
    let id: String
    let file: String
    let album: String
    let name: String
}

/// Photos picked on the phone are turned into JPEGs straight away and kept in a queue on disk,
/// then sent one by one. If the hub can't be reached they wait and go next time it can.
@Observable
@MainActor
final class PhotoQueue {
    var pending: [PendingPhoto] = []
    var preparing = 0
    var sent = 0
    var skipped = 0
    var failed = 0
    var uploading = false
    var lastError: String?

    @ObservationIgnored weak var client: HubClient?
    private let dir: URL
    @ObservationIgnored private var bgID: UIBackgroundTaskIdentifier = .invalid

    init() {
        dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("uploads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let raw = try? Data(contentsOf: dir.appendingPathComponent("queue.json")),
           let list = try? JSONDecoder().decode([PendingPhoto].self, from: raw) { pending = list }
    }

    private func saveQueue() {
        if let raw = try? JSONEncoder().encode(pending) { try? raw.write(to: dir.appendingPathComponent("queue.json"), options: .atomic) }
    }

    func resetCounts() { sent = 0; skipped = 0; failed = 0; lastError = nil }

    /// maxSide: longest edge in pixels (nil = keep the original size, up to 4096)
    func add(_ items: [PhotosPickerItem], album: String, maxSide: CGFloat?) async {
        preparing += items.count
        for item in items {
            let ident = item.itemIdentifier ?? UUID().uuidString
            if let raw = try? await item.loadTransferable(type: Data.self) {
                let side = maxSide ?? 4096
                let jpeg = await Task.detached(priority: .userInitiated) { PhotoQueue.makeJPEG(raw, maxSide: side) }.value
                if let jpeg {
                    let id = UUID().uuidString
                    let file = id + ".jpg"
                    do {
                        try jpeg.write(to: dir.appendingPathComponent(file), options: .atomic)
                        // same photo + same size -> same name, so the hub skips repeats
                        let name = "iphone-" + PhotoQueue.shortHash(ident + "@\(Int(side))") + ".jpg"
                        pending.append(PendingPhoto(id: id, file: file, album: album, name: name))
                        saveQueue()
                    } catch { failed += 1; lastError = "Couldn't store a photo: \(error.localizedDescription)" }
                } else { failed += 1; lastError = "One photo couldn't be read (is it still in iCloud?)" }
            } else { failed += 1; lastError = "One photo couldn't be loaded from the library" }
            preparing -= 1
        }
        kick()
    }

    func kick() {
        guard !uploading, !pending.isEmpty, client != nil else { return }
        Task { await run() }
    }

    private func run() async {
        guard !uploading else { return }
        uploading = true
        bgID = UIApplication.shared.beginBackgroundTask(withName: "photo-upload") { [weak self] in
            MainActor.assumeIsolated { self?.endBackground() }   // iOS calls this on the main thread
        }
        defer { uploading = false; endBackground() }
        while let p = pending.first, let client {
            let url = dir.appendingPathComponent(p.file)
            if FileManager.default.fileExists(atPath: url.path) {
                do {
                    let raw = try await client.upload(file: url, path: "/api/me/photos", query: ["album": p.album, "name": p.name], contentType: "image/jpeg")
                    let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any]
                    if (obj?["skipped"] as? Bool) == true { skipped += 1 } else { sent += 1 }
                } catch HubError.rejected(let m) {
                    failed += 1
                    lastError = m
                } catch {
                    lastError = error.localizedDescription   // offline: leave it queued
                    return
                }
            }
            try? FileManager.default.removeItem(at: url)
            if !pending.isEmpty { pending.removeFirst() }
            saveQueue()
        }
    }

    private func endBackground() {
        if bgID != .invalid { UIApplication.shared.endBackgroundTask(bgID); bgID = .invalid }
    }

    func clear() {
        for p in pending { try? FileManager.default.removeItem(at: dir.appendingPathComponent(p.file)) }
        pending = []
        saveQueue()
    }

    // Decode HEIC/JPEG/PNG, put it upright, shrink it, and save as JPEG (old iPads can't show HEIC)
    nonisolated static func makeJPEG(_ data: Data, maxSide: CGFloat) -> Data? {
        guard let img = UIImage(data: data) else { return nil }
        let longest = max(img.size.width, img.size.height)
        guard longest > 0 else { return nil }
        let scale = min(1, maxSide / longest)
        let size = CGSize(width: (img.size.width * scale).rounded(), height: (img.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = true
        let drawn = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            img.draw(in: CGRect(origin: .zero, size: size))
        }
        return drawn.jpegData(compressionQuality: 0.85)
    }

    nonisolated static func shortHash(_ s: String) -> String {
        var h: UInt64 = 0xcbf29ce484222325
        for b in s.utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }
        return String(h, radix: 16)
    }
}

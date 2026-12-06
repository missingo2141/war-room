import SwiftUI
import PhotosUI
import Photos

struct PhotosTab: View {
    @Environment(AppStore.self) private var store
    @Environment(PhotoQueue.self) private var queue
    @State private var picked: [PhotosPickerItem] = []
    @AppStorage("photoAlbum") private var album = ""
    @AppStorage("photoSize") private var size = 2560
    @State private var newAlbum = ""
    @State private var makingAlbum = false

    private var targetAlbum: String {
        makingAlbum ? newAlbum.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "/", with: "-") : album
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Album", selection: $album) {
                        ForEach(store.data.albums) { a in Text("\(a.label) (\(a.count))").tag(a.name) }
                        if !store.data.albums.contains(where: { $0.name == album }) { Text(album.isEmpty ? "Main photo folder" : album).tag(album) }
                    }
                    .disabled(makingAlbum)
                    Toggle("New album", isOn: $makingAlbum.animation())
                    if makingAlbum {
                        TextField("Album name (e.g. Holiday 2026)", text: $newAlbum)
                    }
                    Picker("Size", selection: $size) {
                        Text("Wall size (2560 px, quick)").tag(2560)
                        Text("Large (4096 px)").tag(4096)
                    }
                } header: {
                    Text("Upload to")
                } footer: {
                    Text("Albums are folders in the hub's photos folder; the screensaver can show any of them. Photos are sent as JPEG so the old iPads can show them.")
                }

                Section {
                    PhotosPicker(selection: $picked, maxSelectionCount: nil, selectionBehavior: .ordered, matching: .images,
                                 preferredItemEncoding: .compatible, photoLibrary: .shared()) {
                        Label("Choose photos…", systemImage: "photo.stack")
                    }
                    .disabled(makingAlbum && targetAlbum.isEmpty)
                }

                Section("Uploads") {
                    if queue.preparing > 0 {
                        HStack { ProgressView(); Text("Getting \(queue.preparing) photo\(queue.preparing == 1 ? "" : "s") ready…") }
                    }
                    if queue.uploading {
                        HStack { ProgressView(); Text("Sending… \(queue.pending.count) to go") }
                    } else if !queue.pending.isEmpty {
                        Text("\(queue.pending.count) waiting for the hub").foregroundStyle(.orange)
                        Button("Try now") { queue.kick() }
                    }
                    if queue.sent + queue.skipped + queue.failed > 0 {
                        Text("Sent \(queue.sent)" + (queue.skipped > 0 ? " · \(queue.skipped) already there" : "") + (queue.failed > 0 ? " · \(queue.failed) failed" : ""))
                            .foregroundStyle(.secondary)
                    }
                    if let e = queue.lastError { Text(e).font(.footnote).foregroundStyle(.red) }
                    if queue.pending.isEmpty && queue.preparing == 0 && queue.sent + queue.skipped + queue.failed == 0 {
                        Text("Nothing waiting").foregroundStyle(.secondary)
                    }
                    if !queue.pending.isEmpty && !queue.uploading {
                        Button("Cancel waiting uploads", role: .destructive) { queue.clear() }
                    }
                }
            }
            .navigationTitle("Photos")
            .onChange(of: picked) { _, items in
                guard !items.isEmpty else { return }
                let dest = targetAlbum
                let side = CGFloat(size)
                picked = []
                queue.resetCounts()
                if makingAlbum { album = dest; makingAlbum = false; newAlbum = "" }
                Task { await queue.add(items, album: dest, maxSide: side) }
            }
        }
    }
}

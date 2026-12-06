import Foundation
import Observation
import UIKit
import Network
import BackgroundTasks
import UserNotifications

/// The app's single source of truth. Keeps a copy of the hub's data on the phone, queues changes made while
/// the hub can't be reached ("outbox") and sends them, in order, as soon as it can (e.g. back on home Wi-Fi).
@Observable
@MainActor
final class AppStore {
    static let bgTaskId = "com.missingo2141.warroom.sync"

    private(set) var addresses: [String]
    private(set) var token: String?
    var data = Snapshot()
    var syncing = false
    var reachable: Bool?            // nil = not tried yet
    var lastError: String?
    var banner: String?

    let client: HubClient
    let photos: PhotoQueue
    private let monitor = NWPathMonitor()
    @ObservationIgnored private var netTask: Task<Void, Never>?
    private let fileURL: URL

    init() {
        let defaults = UserDefaults.standard
        addresses = defaults.stringArray(forKey: "addresses") ?? []
        token = defaults.string(forKey: "token")
        client = HubClient(addresses: addresses, token: token)
        photos = PhotoQueue()
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        fileURL = dir.appendingPathComponent("warroom.json")
        if let raw = try? Data(contentsOf: fileURL), let snap = try? JSONDecoder().decode(Snapshot.self, from: raw) { data = snap }
        photos.client = client
        // Network changed (e.g. joined the home Wi-Fi): try to sync a moment later
        monitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in self?.networkChanged() }
        }
        monitor.start(queue: DispatchQueue(label: "net"))
    }

    // MARK: - Basics

    var me: Me? { data.me }
    var serverNowMs: Double { Date().timeIntervalSince1970 * 1000 + data.serverOffsetMs }
    var currentBase: URL? { client.current ?? addresses.first.flatMap(URL.init(string:)) }

    func save() {
        if let raw = try? JSONEncoder().encode(data) { try? raw.write(to: fileURL, options: .atomic) }
    }

    func setAddresses(_ list: [String]) {
        var seen = Set<String>()
        addresses = list.compactMap(HubClient.normalise).filter { seen.insert($0).inserted }
        client.addresses = addresses
        UserDefaults.standard.set(addresses, forKey: "addresses")
    }

    private func networkChanged() {
        netTask?.cancel()
        netTask = Task {
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { await sync() }
        }
    }

    // MARK: - Signing in

    func fetchPeople(address: String) async throws -> [Person] {
        guard let a = HubClient.normalise(address) else { throw HubError.rejected("Enter the hub's address, e.g. 192.168.0.131:8080") }
        setAddresses([a] + addresses)
        struct Reply: Decodable { let people: [Person] }
        let r = try await client.get("/api/public/people", as: Reply.self)
        if r.people.isEmpty { throw HubError.rejected("No people yet. Add yourself in the admin page: People → Add person.") }
        return r.people
    }

    func signIn(person: Person, pin: String) async throws {
        let raw = try await client.send("POST", "/api/public/login", json: ["id": person.id, "pin": pin, "device": UIDevice.current.name])
        guard let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any], let tok = obj["token"] as? String else {
            throw HubError.rejected("The hub is too old for the app. Press Update in the admin page first.")
        }
        token = tok
        client.token = tok
        UserDefaults.standard.set(tok, forKey: "token")
        if data.me?.id != person.id { data = Snapshot() }   // someone else's copy: start fresh
        await sync()
    }

    func signOut() async {
        _ = try? await client.send("POST", "/api/public/logout", json: [:])
        forgetSignIn(message: nil)
    }

    private func forgetSignIn(message: String?) {
        token = nil
        client.token = nil
        UserDefaults.standard.removeObject(forKey: "token")
        data = Snapshot()
        save()
        lastError = message
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    }

    // MARK: - Sync

    func sync() async {
        guard token != nil, !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            try await flush()
            let r = try await client.get("/api/me/sync", as: SyncResponse.self)
            apply(r)
            reachable = true
            if lastError?.hasPrefix("Can't reach") == true { lastError = nil }
            save()
            rescheduleLocalReminders()
            photos.kick()
        } catch HubError.unreachable {
            reachable = false
        } catch HubError.unauthorized {
            forgetSignIn(message: HubError.unauthorized.localizedDescription)
        } catch {
            lastError = error.localizedDescription
        }
    }

    func backgroundSync() async {
        scheduleBackgroundSync()
        await sync()
    }

    func scheduleBackgroundSync() {
        let req = BGAppRefreshTaskRequest(identifier: Self.bgTaskId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    /// Send queued changes in order. Stops (keeping the rest) when the hub can't be reached.
    private func flush() async throws {
        while let op = data.outbox.first {
            do {
                try await perform(op)
            } catch HubError.rejected(let m) {
                lastError = "A change was refused by the hub: \(m)"
            }
            data.outbox.removeFirst()
            save()
        }
    }

    private func perform(_ op: Op) async throws {
        switch op {
        case .saveNote(let n):
            try await client.send("PUT", "/api/me/notes/\(n.id)", json: [
                "title": n.title, "body": n.body, "shared": n.shared, "pinned": n.pinned,
                "updatedAt": n.updatedAt, "deleted": n.deleted ?? false])
        case .addTask(let list, let item):
            try await client.send("POST", "/api/me/tasks/\(list)", json: ["id": item.id, "text": item.text])
            if item.done { try await client.send("PUT", "/api/me/tasks/\(list)/\(item.id)", json: ["done": true]) }
        case .updateTask(let list, let item):
            do {
                try await client.send("PUT", "/api/me/tasks/\(list)/\(item.id)", json: ["text": item.text, "done": item.done])
            } catch HubError.rejected(_) { /* someone deleted it meanwhile: nothing to do */ }
        case .deleteTask(let list, let id):
            try await client.send("DELETE", "/api/me/tasks/\(list)/\(id)")
        case .saveReminder(let r):
            try await client.send("PUT", "/api/me/reminders/\(r.id)", json: [
                "text": r.text, "at": r.at, "phone": r.phone ?? true, "displays": r.displays ?? [],
                "repeat": r.repeatRule ?? "none", "done": r.done ?? false, "deleted": r.deleted ?? false,
                "sound": r.sound ?? "chime", "color": r.color ?? "amber"])
        }
    }

    private func apply(_ r: SyncResponse) {
        data.serverOffsetMs = r.serverNow - Date().timeIntervalSince1970 * 1000
        data.me = r.user
        data.people = r.people
        data.displays = r.displays
        data.layouts = r.layouts
        data.timers = r.timers
        data.alerts = r.alerts
        data.albums = r.albums
        data.sounds = r.sounds
        data.timezone = r.timezone
        data.hubVersion = r.version
        data.lastSync = Date()
        // Only take the hub's notes/tasks/reminders when nothing of ours is still waiting to go,
        // otherwise an edit made during this sync would flick back until the next one.
        if data.outbox.isEmpty {
            data.notes = r.notes.filter { !($0.deleted ?? false) }
            data.lists = r.lists
            data.reminders = r.reminders.filter { !($0.deleted ?? false) }
        } else {
            Task { try? await Task.sleep(for: .seconds(2)); await self.sync() }
        }
    }

    private func enqueue(_ op: Op) {
        data.outbox.append(op)
        save()
        Task { await sync() }
    }

    // MARK: - Notes (private unless shared)

    func newNote() -> Note {
        Note(id: IDs.new(), owner: me?.id ?? "", ownerName: me?.name, title: "", body: "", shared: false, pinned: false, updatedAt: serverNowMs, deleted: false)
    }

    func saveNote(_ note: Note) {
        var n = note
        n.updatedAt = serverNowMs
        if let i = data.notes.firstIndex(where: { $0.id == n.id }) { data.notes[i] = n } else { data.notes.insert(n, at: 0) }
        // only the latest version of a note needs sending
        data.outbox.removeAll { if case .saveNote(let o) = $0 { return o.id == n.id }; return false }
        enqueue(.saveNote(n))
    }

    func deleteNote(_ note: Note) {
        var n = note
        n.deleted = true
        n.updatedAt = serverNowMs
        data.notes.removeAll { $0.id == n.id }
        data.outbox.removeAll { if case .saveNote(let o) = $0 { return o.id == n.id }; return false }
        enqueue(.saveNote(n))
    }

    // MARK: - Tasks (shared; the wall's Tasks panels show them)

    func addTask(list: String, text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let i = data.lists.firstIndex(where: { $0.id == list }) else { return }
        let item = TaskItem(id: IDs.new(), text: String(t.prefix(120)), done: false, by: me?.name)
        data.lists[i].items.append(item)
        enqueue(.addTask(list: list, item: item))
    }

    func toggleTask(list: String, item: TaskItem) {
        guard let i = data.lists.firstIndex(where: { $0.id == list }),
              let j = data.lists[i].items.firstIndex(where: { $0.id == item.id }) else { return }
        data.lists[i].items[j].done.toggle()
        enqueue(.updateTask(list: list, item: data.lists[i].items[j]))
    }

    func deleteTask(list: String, item: TaskItem) {
        guard let i = data.lists.firstIndex(where: { $0.id == list }) else { return }
        data.lists[i].items.removeAll { $0.id == item.id }
        enqueue(.deleteTask(list: list, id: item.id))
    }

    // MARK: - Reminders

    func saveReminder(_ r: Reminder) {
        if let i = data.reminders.firstIndex(where: { $0.id == r.id }) { data.reminders[i] = r } else { data.reminders.append(r) }
        rescheduleLocalReminders()
        enqueue(.saveReminder(r))
    }

    func deleteReminder(_ r: Reminder) {
        var x = r
        x.deleted = true
        data.reminders.removeAll { $0.id == r.id }
        rescheduleLocalReminders()
        enqueue(.saveReminder(x))
    }

    /// Without ntfy set up, reminders still pop up on this phone (scheduled here, so they work offline too).
    func rescheduleLocalReminders() {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        guard (me?.ntfy?.topic ?? "").isEmpty else { return }
        let due = data.reminders.filter { !($0.done ?? false) && !($0.deleted ?? false) && ($0.phone ?? true) }
        guard !due.isEmpty else { return }
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        let cal = Calendar.current
        for r in due {
            let content = UNMutableNotificationContent()
            content.title = "Reminder"
            content.body = r.text
            content.sound = .default
            let trigger: UNCalendarNotificationTrigger
            switch r.repeatRule ?? "none" {
            case "daily": trigger = UNCalendarNotificationTrigger(dateMatching: cal.dateComponents([.hour, .minute], from: r.date), repeats: true)
            case "weekly": trigger = UNCalendarNotificationTrigger(dateMatching: cal.dateComponents([.weekday, .hour, .minute], from: r.date), repeats: true)
            default:
                guard r.date > Date() else { continue }
                trigger = UNCalendarNotificationTrigger(dateMatching: cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: r.date), repeats: false)
            }
            center.add(UNNotificationRequest(identifier: "rem-" + r.id, content: content, trigger: trigger))
        }
    }

    // MARK: - Things that only make sense live (sent straight away, not queued)

    @discardableResult
    func act(_ method: String, _ path: String, _ json: [String: Any]? = nil, done: String? = nil) async -> Bool {
        do {
            try await client.send(method, path, json: json)
            if let done { banner = done }
            await sync()
            return true
        } catch HubError.unauthorized {
            forgetSignIn(message: HubError.unauthorized.localizedDescription)
        } catch {
            lastError = error.localizedDescription
        }
        return false
    }
}

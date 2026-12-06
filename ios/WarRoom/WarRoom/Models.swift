import Foundation

// Everything the hub sends in GET /api/me/sync. Extra fields from the hub are ignored.

struct Person: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    var color: String?
}

struct NtfySettings: Codable, Equatable {
    var server: String
    var topic: String
    var on: [String: Bool]

    struct Event: Hashable { let key: String; let label: String; let detail: String }
    static let events: [Event] = [
        Event(key: "alarms", label: "Alarms", detail: "An alarm starts ringing on the wall"),
        Event(key: "timers", label: "Timers", detail: "A timer reaches zero"),
        Event(key: "reminders", label: "Reminders", detail: "Your reminders when they're due"),
        Event(key: "twitch", label: "Twitch", detail: "Channels you've starred go live"),
        Event(key: "messages", label: "Messages", detail: "Messages from people, and alerts they put on the wall"),
        Event(key: "hub", label: "Hub problems", detail: "A screen goes offline, the hub restarts or updates")
    ]
}

struct Me: Codable {
    let id: String
    let name: String
    let admin: Bool
    var screens: [String]?
    var alertScreens: [String]?
    var ntfy: NtfySettings?
}

struct Note: Codable, Identifiable, Hashable {
    var id: String
    var owner: String
    var ownerName: String?
    var title: String
    var body: String
    var shared: Bool
    var pinned: Bool
    var updatedAt: Double
    var deleted: Bool?
}

struct TaskItem: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var done: Bool
    var by: String?
}

struct TaskList: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var items: [TaskItem]
}

struct Reminder: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var at: Double            // milliseconds since 1970
    var phone: Bool?
    var displays: [String]?
    var repeatRule: String?   // "none", "daily", "weekly"
    var done: Bool?
    var deleted: Bool?
    var sound: String?
    var color: String?

    enum CodingKeys: String, CodingKey {
        case id, text, at, phone, displays, done, deleted, sound, color
        case repeatRule = "repeat"
    }

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct Display: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let online: Bool
    var sleep: Bool?
    var mine: Bool?
    var layoutId: String?
    var cast: String?
}

struct Layout: Codable, Identifiable, Hashable {
    let id: String
    let name: String
}

struct HubTimer: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let mode: String
    let duration: Double
    let running: Bool
    let startedAt: Double
    let accumulated: Double

    /// Seconds left (countdown) or elapsed (stopwatch) at the hub's "now" in milliseconds
    func seconds(atServerMs now: Double) -> Double {
        let elapsed = accumulated + (running ? now - startedAt : 0)
        return mode == "countdown" ? duration - elapsed / 1000 : elapsed / 1000
    }
}

struct WallAlert: Codable, Identifiable, Hashable {
    let id: String
    let title: String
    var sub: String?
    var color: String?
    var until: Double?
}

struct Album: Codable, Identifiable, Hashable {
    let name: String
    let count: Int
    var id: String { name }
    var label: String { name.isEmpty ? "Main photo folder" : name }
}

struct SyncResponse: Codable {
    let serverNow: Double
    let version: String
    let timezone: String
    let user: Me
    let people: [Person]
    let notes: [Note]
    let lists: [TaskList]
    let reminders: [Reminder]
    let displays: [Display]
    let layouts: [Layout]
    let timers: [HubTimer]
    let alerts: [WallAlert]
    let albums: [Album]
    let sounds: [String]
}

/// Changes made on the phone that still have to reach the hub (kept on disk, sent in order).
enum Op: Codable {
    case saveNote(Note)
    case addTask(list: String, item: TaskItem)
    case updateTask(list: String, item: TaskItem)
    case deleteTask(list: String, id: String)
    case saveReminder(Reminder)
}

/// What the phone keeps between launches.
struct Snapshot: Codable {
    var me: Me?
    var people: [Person] = []
    var notes: [Note] = []
    var lists: [TaskList] = []
    var reminders: [Reminder] = []
    var displays: [Display] = []
    var layouts: [Layout] = []
    var timers: [HubTimer] = []
    var alerts: [WallAlert] = []
    var albums: [Album] = []
    var sounds: [String] = []
    var timezone: String = "Australia/Sydney"
    var hubVersion: String = ""
    var serverOffsetMs: Double = 0
    var lastSync: Date?
    var outbox: [Op] = []
}

enum IDs {
    static func new() -> String {
        String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(16))
    }
}

let wallColors = ["red", "green", "amber", "blue", "white", "orange", "purple"]

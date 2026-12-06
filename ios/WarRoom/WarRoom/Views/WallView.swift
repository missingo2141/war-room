import SwiftUI

struct WallView: View {
    @Environment(AppStore.self) private var store
    @State private var showAlert = false
    @State private var showCountdown = false

    var body: some View {
        NavigationStack {
            List {
                Section { SyncBadge() }

                if !store.data.alerts.isEmpty {
                    Section("On the wall now") {
                        ForEach(store.data.alerts) { a in
                            HStack {
                                Circle().fill(wallColor(a.color)).frame(width: 10, height: 10)
                                VStack(alignment: .leading) {
                                    Text(a.title).bold()
                                    if let s = a.sub, !s.isEmpty { Text(s).font(.caption).foregroundStyle(.secondary) }
                                }
                                Spacer()
                                Button("Dismiss") {
                                    Task { await store.act("POST", "/api/me/alerts/\(a.id)/dismiss") }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                    }
                }

                Section("Screens") {
                    if store.data.displays.isEmpty { Text("No screens yet").foregroundStyle(.secondary) }
                    ForEach(store.data.displays) { d in
                        NavigationLink(value: d.id) { DisplayRow(display: d) }
                    }
                }

                if !store.data.timers.isEmpty {
                    Section("Timers") {
                        ForEach(store.data.timers) { t in TimerRow(timer: t) }
                    }
                }

                Section("Put on the wall") {
                    Button { showAlert = true } label: { Label("Alert…", systemImage: "exclamationmark.bubble") }
                    Button { showCountdown = true } label: { Label("Event countdown…", systemImage: "hourglass") }
                }
            }
            .navigationTitle("War Room")
            .navigationDestination(for: String.self) { id in DisplayDetail(displayID: id) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink { SettingsView() } label: { Image(systemName: "gearshape") }
                }
            }
            .refreshable { await store.sync() }
            .sheet(isPresented: $showAlert) { SendAlertSheet() }
            .sheet(isPresented: $showCountdown) { CountdownSheet() }
        }
    }
}

func wallColor(_ name: String?) -> Color {
    switch name ?? "" {
    case "red": return .red
    case "green": return .green
    case "amber": return Color(red: 1, green: 0.75, blue: 0)
    case "blue": return .blue
    case "orange": return .orange
    case "purple": return .purple
    case "white": return .gray
    default: return .secondary
    }
}

struct DisplayRow: View {
    let display: Display
    @Environment(AppStore.self) private var store

    var body: some View {
        HStack {
            Circle().fill(display.online ? Color.green : Color.gray).frame(width: 9, height: 9)
            VStack(alignment: .leading, spacing: 2) {
                Text(display.name)
                Text(subtitle).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var subtitle: String {
        if !display.online { return "Offline" }
        if display.sleep == true { return "Asleep" }
        if let c = display.cast, !c.isEmpty { return "Showing: " + c }
        return store.data.layouts.first(where: { $0.id == display.layoutId })?.name ?? ""
    }
}

struct DisplayDetail: View {
    let displayID: String
    @Environment(AppStore.self) private var store

    var body: some View {
        let d = store.data.displays.first { $0.id == displayID }
        List {
            if let d {
                Section {
                    DisplayRow(display: d)
                    if let c = d.cast, !c.isEmpty {
                        Button(role: .destructive) {
                            Task { await store.act("POST", "/api/me/screen/\(d.id)", ["stop": true], done: "Stopped") }
                        } label: { Label("Stop \(c)", systemImage: "stop.circle") }
                    }
                }
                Section {
                    ForEach(store.data.layouts) { l in
                        Button {
                            Task { await store.act("POST", "/api/me/screen/\(d.id)", ["layoutId": l.id], done: "\(d.name): \(l.name)") }
                        } label: {
                            HStack {
                                Text(l.name).foregroundStyle(.primary)
                                Spacer()
                                if l.id == d.layoutId { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }
                        }
                        .disabled(d.mine != true)
                    }
                } header: {
                    Text("Layout")
                } footer: {
                    if d.mine != true { Text("This screen isn't assigned to you. An admin can tick it under People → Runs screens.") }
                }
            } else {
                Text("That screen is gone").foregroundStyle(.secondary)
            }
        }
        .navigationTitle(d?.name ?? "Screen")
    }
}

struct TimerRow: View {
    let timer: HubTimer
    @Environment(AppStore.self) private var store

    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(timer.name)
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Text(Self.format(timer.seconds(atServerMs: store.serverNowMs)))
                        .font(.title3.monospacedDigit().bold())
                        .foregroundStyle(timer.running ? Color.primary : Color.secondary)
                }
            }
            Spacer()
            Button {
                Task { await store.act("POST", "/api/me/timers/\(timer.id)/\(timer.running ? "pause" : "start")") }
            } label: { Image(systemName: timer.running ? "pause.fill" : "play.fill") }
            .buttonStyle(.bordered)
            Button {
                Task { await store.act("POST", "/api/me/timers/\(timer.id)/reset") }
            } label: { Image(systemName: "arrow.counterclockwise") }
            .buttonStyle(.bordered)
        }
    }

    static func format(_ secs: Double) -> String {
        let neg = secs < 0
        let s = Int(abs(secs).rounded(.down))
        let h = s / 3600, m = (s % 3600) / 60, r = s % 60
        let body = h > 0 ? String(format: "%d:%02d:%02d", h, m, r) : String(format: "%02d:%02d", m, r)
        return (neg ? "-" : "") + body
    }
}

/// Pick screens; none ticked can mean "all" where the caller says so
struct ScreenPicker: View {
    @Binding var selected: Set<String>
    @Environment(AppStore.self) private var store

    var body: some View {
        ForEach(store.data.displays) { d in
            Toggle(isOn: Binding(get: { selected.contains(d.id) },
                                 set: { on in if on { selected.insert(d.id) } else { selected.remove(d.id) } })) {
                HStack {
                    Text(d.name)
                    if !d.online { Text("offline").font(.caption).foregroundStyle(.secondary) }
                }
            }
        }
    }
}

struct SendAlertSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var message = ""
    @State private var colour = "red"
    @State private var sound = "chime"
    @State private var seconds = 30
    @State private var screens = Set<String>()
    @State private var sending = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title (e.g. DINNER)", text: $title)
                    TextField("Message (optional)", text: $message)
                }
                Section {
                    Picker("Colour", selection: $colour) { ForEach(wallColors, id: \.self) { Text($0.capitalized).tag($0) } }
                    Picker("Sound", selection: $sound) {
                        ForEach(store.data.sounds.isEmpty ? ["chime"] : store.data.sounds, id: \.self) { s in
                            Text(s.hasPrefix("file:") ? String(s.dropFirst(5)) : s.capitalized).tag(s)
                        }
                    }
                    Stepper("On screen \(seconds) s", value: $seconds, in: 10...900, step: 10)
                }
                Section {
                    ScreenPicker(selected: $screens)
                } header: { Text("Screens") } footer: { Text("Leave them all unticked for every screen.") }
            }
            .navigationTitle("Alert on the wall")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        sending = true
                        Task {
                            let ok = await store.act("POST", "/api/me/push", [
                                "type": "alert", "title": title.isEmpty ? "Alert" : title, "sub": message,
                                "color": colour, "sound": sound, "seconds": seconds, "displays": Array(screens)], done: "Sent to the wall")
                            sending = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(sending || title.isEmpty)
                }
            }
        }
    }
}

struct CountdownSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var label = ""
    @State private var when = Date().addingTimeInterval(86400)
    @State private var zone = ""
    @State private var colour = "green"
    @State private var screens = Set<String>()
    @State private var sending = false

    struct Zone: Hashable { let id: String; let name: String }
    static let zones: [Zone] = [
        Zone(id: "Australia/Sydney", name: "Sydney"), Zone(id: "Australia/Brisbane", name: "Brisbane"),
        Zone(id: "America/New_York", name: "US Eastern (ET)"), Zone(id: "America/Chicago", name: "US Central (CT)"),
        Zone(id: "America/Denver", name: "US Mountain (MT)"), Zone(id: "America/Los_Angeles", name: "US Pacific (PT)"),
        Zone(id: "Europe/London", name: "London (UK)"), Zone(id: "Europe/Paris", name: "Central Europe"),
        Zone(id: "Asia/Tokyo", name: "Tokyo"), Zone(id: "UTC", name: "UTC")]

    private var zoneChoices: [Zone] {
        Self.zones.contains { $0.id == store.data.timezone } ? Self.zones : [Zone(id: store.data.timezone, name: store.data.timezone)] + Self.zones
    }

    private var tz: TimeZone { TimeZone(identifier: zone) ?? .current }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What (e.g. Fortnite event)", text: $label)
                    Picker("Time zone", selection: $zone) {
                        ForEach(zoneChoices, id: \.id) { z in Text(z.name).tag(z.id) }
                    }
                    DatePicker("Starts", selection: $when)
                        .environment(\.timeZone, tz)
                } footer: {
                    Text("Enter the time as the event lists it; the wall also shows it in local time.")
                }
                Section {
                    Picker("Colour", selection: $colour) { ForEach(wallColors, id: \.self) { Text($0.capitalized).tag($0) } }
                }
                Section("Screens") { ScreenPicker(selected: $screens) }
            }
            .navigationTitle("Event countdown")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear { if zone.isEmpty { zone = store.data.timezone } }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        sending = true
                        let f = DateFormatter()
                        f.locale = Locale(identifier: "en_US_POSIX")
                        f.timeZone = tz
                        f.dateFormat = "yyyy-MM-dd'T'HH:mm"
                        let panel: [String: Any] = ["label": label.isEmpty ? "Countdown" : label, "target": f.string(from: when),
                                                    "tz": zone, "color": colour, "showLocal": true]
                        Task {
                            let ok = await store.act("POST", "/api/me/push", ["type": "countdown", "displays": Array(screens), "panel": panel],
                                                     done: "Countdown on the wall")
                            sending = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(sending || screens.isEmpty)
                }
            }
        }
    }
}

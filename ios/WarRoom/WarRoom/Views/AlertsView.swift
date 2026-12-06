import SwiftUI
import UIKit

struct AlertsView: View {
    @Environment(AppStore.self) private var store
    @State private var editing: Reminder?
    @State private var showMessage = false

    private var reminders: [Reminder] {
        store.data.reminders.filter { !($0.deleted ?? false) }.sorted { a, b in
            let ad = a.done ?? false, bd = b.done ?? false
            return ad != bd ? !ad : a.at < b.at
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink { PhoneAlertsView() } label: {
                        Label {
                            VStack(alignment: .leading) {
                                Text("Alerts on this phone")
                                Text(phoneStatus).font(.caption).foregroundStyle(.secondary)
                            }
                        } icon: { Image(systemName: "iphone.radiowaves.left.and.right") }
                    }
                    Button { showMessage = true } label: { Label("Message someone's phone…", systemImage: "paperplane") }
                }

                Section("Reminders") {
                    if reminders.isEmpty { Text("None yet - tap + to add one").foregroundStyle(.secondary) }
                    ForEach(reminders) { r in
                        Button { editing = r } label: {
                            HStack {
                                Image(systemName: (r.done ?? false) ? "checkmark.circle" : "bell")
                                    .foregroundStyle((r.done ?? false) ? Color.secondary : Color.orange)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.text).foregroundStyle((r.done ?? false) ? Color.secondary : Color.primary)
                                    Text(detail(r)).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .swipeActions {
                            Button(role: .destructive) { store.deleteReminder(r) } label: { Label("Delete", systemImage: "trash") }
                        }
                    }
                }
            }
            .navigationTitle("Alerts")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        editing = Reminder(id: IDs.new(), text: "", at: (Date().addingTimeInterval(3600).timeIntervalSince1970 * 1000).rounded(),
                                           phone: true, displays: [], repeatRule: "none", done: false, deleted: false, sound: "chime", color: "amber")
                    } label: { Image(systemName: "plus") }
                }
            }
            .sheet(item: $editing) { r in ReminderEditor(reminder: r) }
            .sheet(isPresented: $showMessage) { MessageSheet() }
            .refreshable { await store.sync() }
        }
    }

    private var phoneStatus: String {
        guard let n = store.me?.ntfy, !n.topic.isEmpty else { return "Not set up - reminders only pop up on this phone" }
        let on = NtfySettings.events.filter { n.on[$0.key] ?? true }.map(\.label)
        return on.isEmpty ? "All turned off" : on.joined(separator: ", ")
    }

    private func detail(_ r: Reminder) -> String {
        var parts = [r.date.formatted(date: .abbreviated, time: .shortened)]
        if r.repeatRule == "daily" { parts.append("every day") }
        if r.repeatRule == "weekly" { parts.append("every week") }
        if let d = r.displays, !d.isEmpty { parts.append("on \(d.count) screen\(d.count == 1 ? "" : "s")") }
        if r.phone == false { parts.append("not on phone") }
        return parts.joined(separator: " · ")
    }
}

struct ReminderEditor: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var r: Reminder
    @State private var when: Date
    @State private var screens: Set<String>

    init(reminder: Reminder) {
        _r = State(initialValue: reminder)
        _when = State(initialValue: reminder.date)
        _screens = State(initialValue: Set(reminder.displays ?? []))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Remind me to…", text: $r.text)
                    DatePicker("When", selection: $when)
                    Picker("Repeat", selection: Binding(get: { r.repeatRule ?? "none" }, set: { r.repeatRule = $0 })) {
                        Text("Never").tag("none")
                        Text("Every day").tag("daily")
                        Text("Every week").tag("weekly")
                    }
                    Toggle("Done", isOn: Binding(get: { r.done ?? false }, set: { r.done = $0 }))
                }
                Section {
                    Toggle("Notify this phone", isOn: Binding(get: { r.phone ?? true }, set: { r.phone = $0 }))
                } footer: {
                    Text((store.me?.ntfy?.topic ?? "").isEmpty ? "Pops up on this phone at that time, even offline."
                         : "Sent by the hub through ntfy, so it arrives even if this app is closed.")
                }
                Section {
                    ScreenPicker(selected: $screens)
                } header: { Text("Also show on screens") } footer: { Text("Shows as an alert on the ticked screens for 5 minutes.") }
            }
            .navigationTitle(r.text.isEmpty ? "New reminder" : "Reminder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        var x = r
                        x.text = x.text.trimmingCharacters(in: .whitespacesAndNewlines)
                        x.at = (when.timeIntervalSince1970 * 1000).rounded()
                        x.displays = Array(screens)
                        if x.at > Date().timeIntervalSince1970 * 1000 && x.repeatRule == "none" { x.done = false }
                        store.saveReminder(x)
                        dismiss()
                    }
                    .disabled(r.text.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

struct MessageSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var to = "all"
    @State private var text = ""
    @State private var sending = false

    var body: some View {
        NavigationStack {
            Form {
                Picker("To", selection: $to) {
                    Text("Everyone").tag("all")
                    ForEach(store.data.people.filter { $0.id != store.me?.id }) { p in Text(p.name).tag(p.id) }
                }
                Section {
                    TextField("Message", text: $text, axis: .vertical).lineLimit(3...8)
                } footer: {
                    Text("Goes to their phone through ntfy (if they've set it up and have Messages turned on).")
                }
            }
            .navigationTitle("Message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        sending = true
                        Task {
                            let ok = await store.act("POST", "/api/me/message", ["to": to, "text": text], done: "Message sent")
                            sending = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(sending || text.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

/// Wall -> phone: the hub posts to an ntfy topic, the free ntfy app shows it (works with this app closed)
struct PhoneAlertsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var n = NtfySettings(server: "https://ntfy.sh", topic: "", on: [:])
    @State private var loaded = false
    @State private var copied = false

    var body: some View {
        Form {
            Section {
                Text("Apple only allows push notifications for paid developer accounts, so the hub sends them through ntfy, a free app.")
                    .font(.footnote).foregroundStyle(.secondary)
                Button { openURL(URL(string: "https://apps.apple.com/app/ntfy/id1625396347")!) } label: {
                    Label("1. Get the free ntfy app", systemImage: "arrow.down.app")
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("2. In ntfy, tap + and subscribe to this topic:")
                    HStack {
                        Text(n.topic.isEmpty ? "-" : n.topic).font(.body.monospaced()).textSelection(.enabled)
                        Spacer()
                        Button(copied ? "Copied" : "Copy") { UIPasteboard.general.string = n.topic; copied = true }
                            .buttonStyle(.bordered).disabled(n.topic.isEmpty)
                    }
                }
                Button { Task { await store.act("POST", "/api/me/ntfy/test", [:], done: "Test sent - check ntfy") } } label: {
                    Label("3. Send a test", systemImage: "bell.and.waves.left.and.right")
                }
                .disabled(n.topic.isEmpty)
            } header: { Text("Set up") } footer: {
                Text("Keep the topic secret: anyone who knows it can read these alerts. Make a new one if it gets out (then subscribe to the new one in ntfy).")
            }

            Section("Send me") {
                ForEach(NtfySettings.events, id: \.key) { e in
                    Toggle(isOn: Binding(get: { n.on[e.key] ?? true }, set: { n.on[e.key] = $0; push() })) {
                        VStack(alignment: .leading) {
                            Text(e.label)
                            Text(e.detail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }

            Section {
                TextField("Server", text: $n.server)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit { push() }
                Button("Make a new topic") { n.topic = Self.newTopic(); copied = false; push() }
                Button("Turn phone alerts off", role: .destructive) { n.topic = ""; push() }
            } header: { Text("Advanced") } footer: {
                Text("Leave the server as https://ntfy.sh unless you run your own ntfy (it needs to forward to Apple for iPhones).")
            }
        }
        .navigationTitle("Alerts on this phone")
        .onAppear {
            guard !loaded else { return }
            loaded = true
            if let cur = store.me?.ntfy { n = cur }
            if n.topic.isEmpty { n.topic = Self.newTopic(); push() }
        }
    }

    private func push() {
        let body: [String: Any] = ["server": n.server, "topic": n.topic, "on": n.on]
        Task { await store.act("PUT", "/api/me/ntfy", body) }
    }

    static func newTopic() -> String {
        let chars = Array("abcdefghijkmnpqrstuvwxyz23456789")
        return "warroom-" + String((0..<14).map { _ in chars.randomElement()! })
    }
}

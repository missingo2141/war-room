import SwiftUI

@main
struct WarRoomApp: App {
    @State private var store = AppStore()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .environment(store.photos)
        }
        .onChange(of: phase) { _, newPhase in
            if newPhase == .active { Task { await store.sync() } }
            if newPhase == .background { store.scheduleBackgroundSync() }
        }
        // iOS wakes the app now and then in the background; use it to send waiting changes
        .backgroundTask(.appRefresh(AppStore.bgTaskId)) {
            await store.backgroundSync()
        }
    }
}

struct RootView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        if store.token == nil {
            SignInView()
        } else {
            TabView {
                WallView().tabItem { Label("Wall", systemImage: "rectangle.grid.2x2") }
                PhotosTab().tabItem { Label("Photos", systemImage: "photo.on.rectangle.angled") }
                NotesView().tabItem { Label("Notes", systemImage: "note.text") }
                TasksView().tabItem { Label("Tasks", systemImage: "checklist") }
                AlertsView().tabItem { Label("Alerts", systemImage: "bell.badge") }
            }
            .task {
                // keep up to date while the app is open
                while !Task.isCancelled {
                    await store.sync()
                    try? await Task.sleep(for: .seconds(30))
                }
            }
            .overlay(alignment: .top) { BannerView() }
        }
    }
}

/// Short confirmations ("Sent to the wall") and errors, shown at the top for a few seconds
struct BannerView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let text = store.banner ?? store.lastError
        if let text {
            Text(text)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(Capsule().fill(store.banner != nil ? Color.green.opacity(0.9) : Color.red.opacity(0.9)))
                .padding(.top, 4)
                .padding(.horizontal)
                .onTapGesture { store.banner = nil; store.lastError = nil }
                .task(id: text) {
                    try? await Task.sleep(for: .seconds(store.banner != nil ? 2.5 : 6))
                    store.banner = nil
                    store.lastError = nil
                }
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}

/// "Synced 1 min ago" / "Offline - 3 changes waiting" line used at the top of lists
struct SyncBadge: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        HStack(spacing: 8) {
            if store.syncing {
                ProgressView().controlSize(.small)
                Text("Syncing…")
            } else if store.reachable == false {
                Image(systemName: "wifi.slash").foregroundStyle(.orange)
                Text(store.data.outbox.isEmpty ? "Hub not reachable - showing saved copy"
                     : "Hub not reachable - \(store.data.outbox.count) change\(store.data.outbox.count == 1 ? "" : "s") waiting")
            } else if let at = store.data.lastSync {
                Image(systemName: "checkmark.circle").foregroundStyle(.green)
                Text("Synced \(at.formatted(.relative(presentation: .named)))")
            } else {
                Text("Not synced yet")
            }
            Spacer()
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
}

import SwiftUI
import WebKit

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var newAddress = ""
    @State private var confirmSignOut = false

    var body: some View {
        Form {
            Section {
                HStack {
                    Text("Signed in as")
                    Spacer()
                    Text((store.me?.name ?? "?") + (store.me?.admin == true ? " (admin)" : "")).foregroundStyle(.secondary)
                }
                NavigationLink {
                    HubWebPage(path: store.me?.admin == true ? "/admin" : "/me")
                        .navigationTitle(store.me?.admin == true ? "Admin" : "My page")
                        .navigationBarTitleDisplayMode(.inline)
                } label: {
                    Label(store.me?.admin == true ? "Full admin page" : "My page on the hub", systemImage: "safari")
                }
            } footer: {
                Text("Everything the web pages can do, inside the app.")
            }

            Section {
                ForEach(store.addresses, id: \.self) { a in
                    HStack {
                        Text(a).font(.callout.monospaced())
                        Spacer()
                        if store.client.current?.absoluteString == a { Text("in use").font(.caption).foregroundStyle(.green) }
                    }
                }
                .onDelete { idx in
                    var list = store.addresses
                    list.remove(atOffsets: idx)
                    store.setAddresses(list)
                }
                .onMove { from, to in
                    var list = store.addresses
                    list.move(fromOffsets: from, toOffset: to)
                    store.setAddresses(list)
                }
                HStack {
                    TextField("Add an address (e.g. VPN)", text: $newAddress)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Add") {
                        store.setAddresses(store.addresses + [newAddress])
                        newAddress = ""
                        Task { await store.sync() }
                    }
                    .disabled(HubClient.normalise(newAddress) == nil)
                }
            } header: {
                Text("Hub addresses")
            } footer: {
                Text("Tried in order. Put the home address first; add an away address later (e.g. through UniFi Teleport, WireGuard or Tailscale) to use the app outside home. Without one, changes wait and sync when you're back on the home Wi-Fi.")
            }

            Section {
                Button {
                    Task { await store.sync() }
                } label: {
                    HStack { Text("Sync now"); Spacer(); if store.syncing { ProgressView() } }
                }
                SyncBadge()
                if !store.data.outbox.isEmpty {
                    Text("\(store.data.outbox.count) change\(store.data.outbox.count == 1 ? "" : "s") waiting to be sent").foregroundStyle(.orange)
                }
            }

            Section {
                Button("Sign out", role: .destructive) { confirmSignOut = true }
            } footer: {
                let app = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
                Text("App \(app) · Hub \(store.data.hubVersion.isEmpty ? "?" : store.data.hubVersion)")
            }
        }
        .navigationTitle("Settings")
        .toolbar { EditButton() }
        .confirmationDialog("Sign out?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { Task { await store.signOut() } }
        } message: {
            Text(store.data.outbox.isEmpty ? "Your notes stay on the hub." : "\(store.data.outbox.count) changes haven't reached the hub yet and will be lost.")
        }
    }
}

/// The hub's own web page (admin or /me), signed in with this app's session
struct HubWebPage: UIViewRepresentable {
    let path: String
    @Environment(AppStore.self) private var store

    func makeUIView(context: Context) -> WKWebView {
        let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        web.allowsBackForwardNavigationGestures = true
        guard let base = store.currentBase, let url = URL(string: base.absoluteString + path) else { return web }
        if let token = store.token, let host = base.host,
           let cookie = HTTPCookie(properties: [.domain: host, .path: "/", .name: "wr_user", .value: token,
                                                .expires: Date().addingTimeInterval(180 * 86400)]) {
            web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) {
                web.load(URLRequest(url: url))
            }
        } else {
            web.load(URLRequest(url: url))
        }
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

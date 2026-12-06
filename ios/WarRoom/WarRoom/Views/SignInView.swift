import SwiftUI

struct SignInView: View {
    @Environment(AppStore.self) private var store
    @State private var address = ""
    @State private var people: [Person] = []
    @State private var personID = ""
    @State private var pin = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("192.168.0.131:8080", text: $address)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button {
                        Task { await findPeople() }
                    } label: {
                        if busy && people.isEmpty { ProgressView() } else { Text("Connect") }
                    }
                    .disabled(address.isEmpty || busy)
                } header: {
                    Text("Hub address")
                } footer: {
                    Text("The address you use for the admin page, without /admin. Connect on the home Wi-Fi the first time.")
                }

                if !people.isEmpty {
                    Section("Who are you?") {
                        Picker("Name", selection: $personID) {
                            ForEach(people) { p in Text(p.name).tag(p.id) }
                        }
                        SecureField("PIN", text: $pin)
                            .keyboardType(.numberPad)
                            .textContentType(.password)
                        Button {
                            Task { await signIn() }
                        } label: {
                            if busy { ProgressView() } else { Text("Sign in").bold() }
                        }
                        .disabled(pin.count < 4 || personID.isEmpty || busy)
                    }
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("War Room")
            .onAppear {
                if address.isEmpty { address = store.addresses.first ?? "" }
                if let e = store.lastError { error = e; store.lastError = nil }
            }
        }
    }

    private func findPeople() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            people = try await store.fetchPeople(address: address)
            if !people.contains(where: { $0.id == personID }) { personID = people.first?.id ?? "" }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func signIn() async {
        guard let person = people.first(where: { $0.id == personID }) else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await store.signIn(person: person, pin: pin)
            pin = ""
        } catch {
            self.error = error.localizedDescription
        }
    }
}

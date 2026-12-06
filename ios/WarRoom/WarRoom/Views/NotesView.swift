import SwiftUI

struct NotesView: View {
    @Environment(AppStore.self) private var store
    @State private var search = ""
    @State private var path: [Note] = []

    private var visible: [Note] {
        let q = search.lowercased()
        return store.data.notes
            .filter { q.isEmpty || $0.title.lowercased().contains(q) || $0.body.lowercased().contains(q) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }
    private var myID: String { store.me?.id ?? "" }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section { SyncBadge() }
                let mine = visible.filter { $0.owner == myID }
                let pinned = mine.filter(\.pinned), rest = mine.filter { !$0.pinned }
                let others = visible.filter { $0.owner != myID }
                if !pinned.isEmpty { Section("Pinned") { rows(pinned) } }
                Section("My notes") {
                    if rest.isEmpty && pinned.isEmpty { Text("No notes yet - tap + to write one").foregroundStyle(.secondary) }
                    rows(rest)
                }
                if !others.isEmpty { Section("Shared by others") { rows(others) } }
            }
            .searchable(text: $search)
            .navigationTitle("Notes")
            .navigationDestination(for: Note.self) { n in NoteEditor(note: n) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { path.append(store.newNote()) } label: { Image(systemName: "square.and.pencil") }
                }
            }
            .refreshable { await store.sync() }
        }
    }

    @ViewBuilder
    private func rows(_ list: [Note]) -> some View {
        ForEach(list) { n in
            NavigationLink(value: n) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack {
                        Text(n.title.isEmpty ? firstLine(n.body) : n.title).font(.headline).lineLimit(1)
                        Spacer()
                        Image(systemName: n.shared ? "person.2" : "lock").font(.caption).foregroundStyle(.secondary)
                    }
                    HStack {
                        Text(Date(timeIntervalSince1970: n.updatedAt / 1000).formatted(date: .abbreviated, time: .shortened))
                        if n.owner != myID { Text("· " + (n.ownerName ?? "")) }
                        Text(n.title.isEmpty ? "" : firstLine(n.body)).lineLimit(1)
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
            }
            .swipeActions {
                if n.owner == myID {
                    Button(role: .destructive) { store.deleteNote(n) } label: { Label("Delete", systemImage: "trash") }
                }
            }
        }
    }

    private func firstLine(_ s: String) -> String {
        let l = s.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init) ?? ""
        return l.isEmpty ? "Empty note" : l
    }
}

struct NoteEditor: View {
    @Environment(AppStore.self) private var store
    @State private var draft: Note
    @State private var saved: Note
    @FocusState private var bodyFocused: Bool

    init(note: Note) {
        _draft = State(initialValue: note)
        _saved = State(initialValue: note)
    }

    private var editable: Bool { draft.owner == (store.me?.id ?? "") }

    var body: some View {
        Form {
            if editable {
                Section {
                    TextField("Title", text: $draft.title).font(.headline)
                    TextEditor(text: $draft.body)
                        .frame(minHeight: 280)
                        .focused($bodyFocused)
                }
                Section {
                    Toggle(isOn: $draft.shared) { Label("Shared with everyone", systemImage: "person.2") }
                    Toggle(isOn: $draft.pinned) { Label("Pinned", systemImage: "pin") }
                } footer: {
                    Text(draft.shared ? "Everyone signed in to the hub can read this note. Only you can change it." : "Private: only you can see this note.")
                }
            } else {
                Section("By \(draft.ownerName ?? "someone")") {
                    Text(draft.title).font(.headline)
                    Text(draft.body).textSelection(.enabled)
                }
            }
        }
        .navigationTitle(draft.title.isEmpty ? "Note" : draft.title)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if editable && draft.title.isEmpty && draft.body.isEmpty { bodyFocused = true } }
        // save a moment after typing stops, and when leaving
        .task(id: draft) {
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { commit() }
        }
        .onDisappear { commit() }
    }

    private func commit() {
        guard editable, draft != saved else { return }
        guard !(draft.title.isEmpty && draft.body.isEmpty) else { return }   // never save an empty new note
        store.saveNote(draft)
        saved = draft
    }
}

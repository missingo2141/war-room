import SwiftUI

struct TasksView: View {
    @Environment(AppStore.self) private var store
    @State private var newText: [String: String] = [:]
    @State private var askName = false
    @State private var listName = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    SyncBadge()
                } footer: {
                    Text("Task lists are shared with everyone and show on the wall in Tasks panels.")
                }
                ForEach(store.data.lists) { list in
                    Section(list.name) {
                        ForEach(list.items) { item in
                            Button {
                                store.toggleTask(list: list.id, item: item)
                            } label: {
                                HStack {
                                    Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(item.done ? Color.green : Color.secondary)
                                        .font(.title3)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(item.text).strikethrough(item.done).foregroundStyle(item.done ? Color.secondary : Color.primary)
                                        if let by = item.by, !by.isEmpty { Text(by).font(.caption2).foregroundStyle(.secondary) }
                                    }
                                }
                            }
                            .swipeActions {
                                Button(role: .destructive) { store.deleteTask(list: list.id, item: item) } label: { Label("Delete", systemImage: "trash") }
                            }
                        }
                        HStack {
                            Image(systemName: "plus").foregroundStyle(.secondary)
                            TextField("Add a task", text: Binding(get: { newText[list.id] ?? "" }, set: { newText[list.id] = $0 }))
                                .submitLabel(.done)
                                .onSubmit {
                                    store.addTask(list: list.id, text: newText[list.id] ?? "")
                                    newText[list.id] = ""
                                }
                        }
                    }
                }
            }
            .navigationTitle("Tasks")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { askName = true } label: { Image(systemName: "folder.badge.plus") }
                }
            }
            .alert("New task list", isPresented: $askName) {
                TextField("Name", text: $listName)
                Button("Add") {
                    let name = listName
                    listName = ""
                    Task { await store.act("POST", "/api/me/tasks", ["name": name], done: "List added") }
                }
                Button("Cancel", role: .cancel) { listName = "" }
            } message: {
                Text("Needs the hub to be reachable.")
            }
            .refreshable { await store.sync() }
        }
    }
}

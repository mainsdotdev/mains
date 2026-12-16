import Foundation

struct CodeChatSection: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
}

struct CodeSidebarPreferences: Codable, Equatable, Sendable {
    var byProject = false
    var collapsed: Set<String> = []
}

struct CodeChatPage: Decodable, Sendable {
    struct Cursor: Codable, Equatable, Sendable {
        let updatedAt: Int64
        let id: String
    }
    var chats: [Conversation]
    let nextCursor: Cursor?
}

/// Each non-pinned group pages independently of the global recent chat window.
enum CodeChatScope: Hashable, Sendable {
    case section(String)
    case workspaces([String])

    func query(accountID: String, cursor: CodeChatPage.Cursor?) throws -> JSONValue {
        var fields: [String: JSONValue] = ["accountId": .string(accountID)]
        switch self {
        case .section(let id): fields["sectionId"] = .string(id)
        case .workspaces(let ids): fields["workspaceIds"] = .array(ids.map(JSONValue.string))
        }
        if let cursor { fields["cursor"] = try .encode(cursor) }
        return .object(fields)
    }

    func includes(_ chat: Conversation, workspace: Workspace) -> Bool {
        guard chat.mode == "developer", chat.assistantId == nil, !chat.isArchived,
              !workspace.isArchived, workspace.id == chat.workspaceId else { return false }
        let replica = chat.isReplica == true || workspace.isReplica == true
        guard replica || chat.pinnedAt == nil else { return false }
        switch self {
        case .section(let id): return !replica && chat.chatSectionId == id
        case .workspaces(let ids): return (replica || chat.chatSectionId == nil) && ids.contains(workspace.id)
        }
    }
}

struct CodeChatGroup: Identifiable {
    let id: String
    let title: String
    let scope: CodeChatScope?
    let project: CodeProject?
    let workspaces: [Workspace]
    let chats: [Conversation]

    func destination(preferred: String?) -> Workspace? {
        let local = workspaces.filter { $0.isReplica != true }
        return local.first { $0.id == preferred } ?? local.first { $0.metadata?.worktree?.enabled != true } ?? local.first
    }
}

struct CodeSidebar {
    let pinned: CodeChatGroup?
    let sections: [CodeChatGroup]
    let projects: [CodeChatGroup]
    let recents: CodeChatGroup?

    init(chats: [Conversation], workspaces: [Workspace], projects: [CodeProject],
         sections: [CodeChatSection], accountID: String?) {
        let available = projects.filter { $0.isArchived != true }
        let projectByID = Dictionary(available.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let localByOrigin = Dictionary(available.compactMap { project -> (String, CodeProject)? in
            guard project.isReplica != true, let origin = project.repository else { return nil }
            return (origin, project)
        }, uniquingKeysWith: { _, last in last })
        let active = workspaces.filter { !$0.isArchived }
        let workspaceByID = Dictionary(active.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let byProject = Dictionary(grouping: active) { workspace -> String? in
            guard let id = workspace.projectId, let project = projectByID[id] else { return nil }
            if project.isReplica == true, let origin = project.repository, let local = localByOrigin[origin] { return local.id }
            return id
        }
        let sectionIDs = Set(sections.map(\.id))
        var pins: [Conversation] = []
        var members: [String: [Conversation]] = [:], byWorkspace: [String: [Conversation]] = [:]
        for chat in chats where chat.mode == "developer" && chat.assistantId == nil && !chat.isArchived {
            guard let id = chat.workspaceId, let workspace = workspaceByID[id],
                  accountID == nil || accountID == chat.accountId else { continue }
            if chat.isReplica != true && workspace.isReplica != true {
                if chat.pinnedAt != nil { pins.append(chat); continue }
                if let section = chat.chatSectionId, sectionIDs.contains(section) {
                    members[section, default: []].append(chat)
                    continue
                }
            }
            byWorkspace[id, default: []].append(chat)
        }
        func newer(_ a: Conversation, _ b: Conversation) -> Bool { (a.updatedAt, a.id) > (b.updatedAt, b.id) }
        pins.sort { ($0.pinnedAt ?? .distantPast, $0.updatedAt, $0.id) > ($1.pinnedAt ?? .distantPast, $1.updatedAt, $1.id) }
        pinned = pins.isEmpty ? nil : CodeChatGroup(id: "pinned", title: "Pinned", scope: nil, project: nil, workspaces: [], chats: pins)
        self.sections = sections.map {
            CodeChatGroup(id: "section-\($0.id)", title: $0.name, scope: .section($0.id), project: nil,
                          workspaces: [], chats: (members[$0.id] ?? []).sorted(by: newer))
        }
        func group(_ project: CodeProject?, _ spaces: [Workspace]) -> CodeChatGroup {
            CodeChatGroup(id: project.map { "project-\($0.id)" } ?? "recents", title: project?.name ?? "Recents",
                          scope: .workspaces(spaces.map(\.id).sorted()), project: project, workspaces: spaces,
                          chats: spaces.flatMap { byWorkspace[$0.id] ?? [] }.sorted(by: newer))
        }
        self.projects = available.sorted {
            let a = $0.sortOrder ?? 0, b = $1.sortOrder ?? 0
            return a == b ? $0.name.localizedStandardCompare($1.name) == .orderedAscending : a < b
        }.compactMap { project in byProject[project.id].map { group(project, $0) } }
        recents = byProject[nil].map { group(nil, $0) }
    }
}

private extension CodeProject {
    var repository: String? {
        let origin = remoteOrigin?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return origin?.isEmpty == false ? origin : nil
    }
}

import Foundation
import Testing
@testable import MainsCore

@Suite struct CodeSidebarTests {
    private let release = CodeChatSection(id: "release", name: "Release")
    private let local = Workspace(id: "checkout", name: "Local", isArchived: false, isReplica: false, projectId: "mains")
    private let project = CodeProject(id: "mains", name: "Mains", icon: nil, sortOrder: 1, remoteOrigin: "host/org/mains")

    private func chat(_ id: String, workspace: String = "checkout", account: String = "account",
                      updated: Double = 0, pin: Double? = nil, section: String? = nil, replica: Bool = false) -> Conversation {
        Conversation(id: id, accountId: account, providerId: "codex", mode: "developer", spaceId: nil,
                     workspaceId: workspace, chatSectionId: section, pinnedAt: pin.map(Date.init(timeIntervalSince1970:)),
                     title: id, status: "succeeded", model: nil, isArchived: false, isReplica: replica, lastError: nil,
                     createdAt: .distantPast, updatedAt: Date(timeIntervalSince1970: updated))
    }

    @Test func pinnedWinsWithoutLosingSectionAndUnavailableSectionsFallBackToTheProject() {
        var newer = chat("new", pin: 2, section: "release")
        let older = chat("old", updated: 5, pin: 1)
        let archived = Workspace(id: "archived", name: "Archived", isArchived: true, isReplica: false, projectId: "mains")
        func list(_ sections: [CodeChatSection]) -> CodeSidebar {
            CodeSidebar(chats: [older, newer, chat("missing", workspace: "unknown"), chat("other", account: "other"),
                                chat("hidden", workspace: "archived", pin: 10)], workspaces: [local, archived],
                        projects: [project], sections: sections, accountID: "account")
        }
        let initial = list([release, .init(id: "empty", name: "Done")])
        #expect(initial.pinned?.chats.map(\.id) == ["new", "old"])
        #expect(initial.sections.map(\.title) == ["Release", "Done"])
        #expect(initial.sections.allSatisfy { $0.chats.isEmpty })
        #expect(initial.projects.first?.chats.isEmpty == true)
        #expect(initial.recents == nil)
        newer.pinnedAt = nil
        #expect(list([release]).sections.first?.chats.map(\.id) == ["new"])
        #expect(list([]).projects.first?.chats.map(\.id) == ["new"])
    }

    @Test func combinesWorktreesAndMatchingReplicasAndUsesDesktopProjectOrder() {
        let tree = Workspace(metadata: .init(worktree: .init(enabled: true), lastBranch: nil), id: "tree",
                             name: "Branch", isArchived: false, isReplica: false, projectId: project.id)
        let bridge = Workspace(id: "synced", name: "Synced", isArchived: false, isReplica: true, projectId: "remote")
        let mirror = CodeProject(id: "remote", name: "Copy", icon: nil, isReplica: true, remoteOrigin: " HOST/Org/Mains ")
        let additional = CodeProject(id: "docs", name: "Z Docs", icon: nil, sortOrder: 0)
        let docs = Workspace(id: "docs", name: "Docs", isArchived: false, isReplica: false, projectId: "docs")
        let loose = Workspace(id: "other", name: "Other", isArchived: false, isReplica: false)
        let sidebar = CodeSidebar(chats: [chat("a"), chat("b", workspace: "tree", updated: 4),
            chat("bridge", workspace: "synced", updated: 2, pin: 3, section: release.id, replica: true),
            chat("loose", workspace: "other")], workspaces: [tree, bridge, local, docs, loose],
            projects: [project, mirror, additional], sections: [release], accountID: "account")
        #expect(sidebar.pinned == nil)
        #expect(sidebar.projects.map(\.title) == ["Z Docs", "Mains"])
        #expect(sidebar.projects.last?.chats.map(\.id) == ["b", "bridge", "a"])
        #expect(sidebar.projects.last?.destination(preferred: "synced")?.id == "checkout")
        #expect(sidebar.projects.last?.destination(preferred: "tree")?.id == "tree")
        #expect(sidebar.recents?.chats.map(\.id) == ["loose"])
    }

    @Test func restoresCollapsedGroupsFromThePreviousWorkspaceViewPreference() throws {
        let saved = Data(#"{"byProject":false,"collapsed":["project-mains"]}"#.utf8)
        let preferences = try JSONDecoder().decode(CodeSidebarPreferences.self, from: saved)
        #expect(preferences.collapsed == ["project-mains"])
    }
}

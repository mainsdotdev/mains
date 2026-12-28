import SwiftUI

struct CodeSidebarGroup<WorkspaceActions: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let group: CodeChatGroup
    let isVisible: Bool
    @Binding var chatAction: ConversationActionRequest?
    let openConversation: (String) -> Void
    let openWorkspace: (String) -> Void
    let workspaceActions: (Workspace) -> WorkspaceActions
    @State private var extra = 0
    @State private var retry = 0
    @State private var loading = false
    @State private var failed = false
    private var expanded: Bool { !session.codeSidebarPreferences.collapsed.contains(group.id) }
    private var step: Int { group.project == nil ? 10 : 5 }
    private var limit: Int { group.scope == nil ? group.chats.count : step + extra }
    private var page: CodeChatPage? { group.scope.flatMap { session.codeChatPages[$0] } }
    private var destination: Workspace? {
        let current = session.conversations.first { $0.id == session.viewingRunID }?.workspaceId
        return group.destination(preferred: current ?? session.selectedSpaceID.flatMap { session.homeTargets[$0]?.workspaceID })
    }

    private struct Request: Equatable {
        let scope: CodeChatScope?
        let revision: Int
        let limit: Int
        let retry: Int
    }

    private var request: Request? {
        guard expanded, isVisible, session.isConnected, session.supportsCodeSidebar,
              !session.codeSectionsUnavailable, group.scope != nil else { return nil }
        return Request(scope: group.scope, revision: session.codeSidebarRevision, limit: limit, retry: retry)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading
            if expanded {
                let chats = page?.chats ?? group.chats
                SidebarConversationRows(session: session, chats: chats.prefix(limit), isIndented: group.project != nil,
                                        chatAction: $chatAction, openConversation: openConversation)
                if failed && request != nil {
                    Button("Retry loading chats") { retry += 1 }
                        .font(.subheadline).frame(minHeight: 44)
                } else if loading && chats.count < limit {
                    ProgressView().controlSize(.small).frame(height: 36)
                } else if chats.count > limit || page?.nextCursor != nil {
                    Button("Show more") { extra += step }
                        .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 44)
                        .accessibilityIdentifier("more-\(group.id)")
                } else if chats.isEmpty {
                    Text("No chats").font(.subheadline).foregroundStyle(.secondary)
                        .frame(minHeight: 36)
                }
            }
        }
        .padding(.bottom, group.project == nil ? 12 : 4)
        .task(id: request) {
            failed = false
            guard let request else { loading = false; return }
            loading = true
            defer { if !Task.isCancelled { loading = false } }
            do { try await session.loadCodeChats(group, showing: request.limit) }
            catch { if !Task.isCancelled { failed = true } }
        }
    }

    private var heading: some View {
        HStack(spacing: 0) {
            SidebarGroupDisclosure(expanded: expanded, identifier: "codeGroup-\(group.id)") {
                session.toggleCodeGroup(group)
            } label: {
                if let project = group.project {
                    RegistryIcon(token: project.icon, fallbackAsset: "registry-project-folder", size: 20)
                    Text(project.name).font(.body.weight(.medium)).foregroundStyle(.primary)
                } else {
                    Text(group.title).font(.footnote.weight(.semibold).width(.expanded)).foregroundStyle(.secondary)
                }
            }
            if group.project != nil, let target = destination {
                SidebarProjectComposeButton(name: target.name, identifier: "newChat-\(group.id)") {
                    openWorkspace(target.id)
                }
            }
        }
        .contextMenu {
            ForEach(group.workspaces) { workspace in
                Button { openWorkspace(workspace.id) } label: {
                    Label(workspace.name, systemImage: workspace.isReplica == true ? "lock" : workspace.pinnedAt != nil ? "pin" : "folder")
                }
                .disabled(workspace.isReplica == true)
                .accessibilityIdentifier("openWorkspace-\(workspace.id)")
            }
            if session.supportsWorkspaceManagement {
                Section {
                    ForEach(group.workspaces.filter { $0.isReplica != true }) { workspace in
                        Menu("Manage \(workspace.name)", systemImage: "gearshape") { workspaceActions(workspace) }
                    }
                }
            }
        }
    }
}

struct SidebarGroupDisclosure<Label: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let expanded: Bool
    let identifier: String
    let toggle: () -> Void
    @ViewBuilder let label: () -> Label
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18), toggle)
        } label: {
            HStack(spacing: 8) {
                label()
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                    .frame(width: 44, height: 44).accessibilityHidden(true)
            }
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
        .accessibilityIdentifier(identifier)
    }
}

struct SidebarProjectComposeButton: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let name: String
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "square.and.pencil").font(.body).foregroundStyle(.secondary)
                .frame(width: 44, height: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("New chat in \(name)")
        .accessibilityIdentifier(identifier)
    }
}

struct SidebarConversationRows<Chats: RandomAccessCollection>: View where Chats.Element == Conversation {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let chats: Chats
    let isIndented: Bool
    @Binding var chatAction: ConversationActionRequest?
    let openConversation: (String) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(chats) { chat in
                row(chat)
            }
        }
    }

    private func row(_ chat: Conversation) -> some View {
        let workspace = session.workspaces.first { $0.id == chat.workspaceId }
        let selected = session.viewingRunID == chat.id
        let branch = workspace?.isReplica == true ? workspace?.metadata?.lastBranch :
            session.gitStates.first { $0.workspaceId == chat.workspaceId }?.branch
        return Button { openConversation(chat.id) } label: {
            HStack(spacing: 7) {
                ProviderMarks(ids: chat.providerIDs, size: 17)
                if workspace?.metadata?.worktree?.enabled == true {
                    Image(systemName: "arrow.triangle.branch").font(.caption).foregroundStyle(.secondary)
                }
                Text(chat.displayTitle).font(.body).foregroundStyle(.primary)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                Spacer(minLength: 0)
                if chat.isActive { Circle().fill(Provider.accent(chat.providerId)).frame(width: 6, height: 6) }
                if chat.isReplica == true { BridgeIcon() }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            // Align child icons with the group title after its 20-point icon and 8-point spacing.
            .padding(.leading, isIndented ? 28 : 0)
            .padding(.trailing, 6)
            .background(selected ? Color.primary.opacity(0.09) : .clear, in: .rect(cornerRadius: 12))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("conversation-\(chat.id)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue([branch, chat.isReplica == true ? "Read only" : nil, chat.isActive ? "Active" : nil,
                             chat.pinnedAt != nil ? "Pinned" : nil]
            .compactMap { $0 }.joined(separator: ", "))
        .contextMenu {
            if let branch { Label(branch, systemImage: "arrow.triangle.branch") }
            ConversationMenuActions(session: session, run: chat, request: $chatAction)
        }
    }
}

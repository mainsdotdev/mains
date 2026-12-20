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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    private var expanded: Bool { !session.codeSidebarPreferences.collapsed.contains(group.id) }
    private var step: Int { group.project == nil ? 10 : 5 }
    private var limit: Int { group.scope == nil ? group.chats.count : step + extra }
    private var indent: CGFloat { group.project == nil ? 0 : 24 }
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
                ForEach(chats.prefix(limit)) { chat in
                    row(chat).padding(.leading, indent)
                }
                if failed && request != nil {
                    Button("Retry loading chats") { retry += 1 }
                        .font(.subheadline).frame(minHeight: 44).padding(.leading, indent)
                } else if loading && chats.count < limit {
                    ProgressView().controlSize(.small).frame(height: 36).padding(.leading, indent)
                } else if chats.count > limit || page?.nextCursor != nil {
                    Button("Show more") { extra += step }
                        .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 44)
                        .padding(.leading, indent).accessibilityIdentifier("more-\(group.id)")
                } else if chats.isEmpty {
                    Text("No chats").font(.subheadline).foregroundStyle(.secondary)
                        .frame(minHeight: 36).padding(.leading, indent)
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
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { session.toggleCodeGroup(group) }
            } label: {
                HStack(spacing: 8) {
                    if let project = group.project {
                        RegistryIcon(token: project.icon, fallbackAsset: "registry-project-folder", size: 20)
                        Text(project.name).font(.body.weight(.medium)).foregroundStyle(.primary)
                    } else {
                        Text(group.title).font(.footnote.weight(.semibold).width(.expanded)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.forward").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .frame(width: 44, height: 44).accessibilityHidden(true)
                }
                .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
            }
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("codeGroup-\(group.id)")
            if group.project != nil, let target = destination {
                Button { openWorkspace(target.id) } label: {
                    Image(systemName: "square.and.pencil").font(.body).foregroundStyle(.secondary)
                        .frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("New chat in \(target.name)")
                .accessibilityIdentifier("newChat-\(group.id)")
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            ForEach(group.workspaces) { workspace in
                Button { openWorkspace(workspace.id) } label: {
                    Label(workspace.name, systemImage: workspace.isReplica == true ? "lock" : workspace.pinnedAt != nil ? "pin" : "folder")
                }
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
            .padding(.horizontal, 6)
            .background(selected ? Color.primary.opacity(0.09) : .clear, in: .rect(cornerRadius: 12))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("conversation-\(chat.id)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue([branch, chat.isReplica == true ? "Read only" : nil, chat.isActive ? "Active" : nil]
            .compactMap { $0 }.joined(separator: ", "))
        .contextMenu {
            if let branch { Label(branch, systemImage: "arrow.triangle.branch") }
            ConversationMenuActions(session: session, run: chat, request: $chatAction)
        }
    }
}

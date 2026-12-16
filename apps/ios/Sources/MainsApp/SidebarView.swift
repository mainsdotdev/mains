import SwiftUI

struct SidebarView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    @Binding var collapsed: Set<String>
    let isVisible: Bool
    let showsContent: Bool
    let layoutWidth: CGFloat
    let overlayProgress: CGFloat?
    let headerTopInset: CGFloat
    let leadingInset: CGFloat
    let closeDrawer: () -> Void
    let openConversation: (String) -> Void
    let openWorkspace: (String) -> Void
    let openProject: (String) -> Void
    let startConversation: () -> Void
    let search: () -> Void
    let settings: () -> Void
    let openHome: () -> Void
    let openWorkInbox: () -> Void
    let openAtlas: () -> Void
    let openMates: () -> Void
    @State private var chatAction: ConversationActionRequest?
    @State private var branchEdit: BranchEdit?
    @State private var workspaceToDelete: WorkspaceDeletion?
    @Namespace private var modeSelection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .subheadline) private var modeLabelWidth: CGFloat = 36
    @ScaledMetric(relativeTo: .title3) private var shortcutIconSize: CGFloat = 24
    static let controlInset: CGFloat = 16
    static let headerDiscSize: CGFloat = 40
    static let openingDuration: TimeInterval = 0.28
    private static let bottomBarHeight: CGFloat = 48
    private static let utilityControlWidth: CGFloat = 48
    private let menuInset: CGFloat = 12
    private let menuIconWidth: CGFloat = 22
    private let menuIconSize: CGFloat = 20
    private let menuIconSpacing: CGFloat = 10
    private let bottomBarTravel: CGFloat = 96
    private let folderAsset = "registry-project-folder"
    private var space: Space? { session.selectedSpace }
    private var modes: [String] {
        ["developer", "work", "chat"].filter { !session.draftSpaces(mode: $0).isEmpty }
    }
    private var chats: [Conversation] {
        session.conversations.filter { $0.assistantId == nil && $0.mode == space?.mode }
    }
    private var unpinnedChats: [Conversation] { chats.filter { $0.pinnedAt == nil } }
    private var pinnedChats: [Conversation] {
        chats.filter { $0.pinnedAt != nil }.sorted {
            ($0.pinnedAt ?? .distantPast, $0.updatedAt) > ($1.pinnedAt ?? .distantPast, $1.updatedAt)
        }
    }
    private var recents: [Conversation] {
        let collections = Set(session.collections.map(\.id))
        return Array(unpinnedChats.filter { $0.collectionId.map(collections.contains) != true }.prefix(20))
    }
    private struct BranchEdit: Identifiable {
        let id: String
        let branch: String
        let owner: Int
    }
    private struct WorkspaceDeletion {
        let workspace: Workspace
        let owner: Int
    }
    var body: some View {
        let slides = overlayProgress != nil && !reduceMotion
        let hiddenFraction = slides ? 1 - (overlayProgress ?? 1) : 0
        // Center the footer on Home's composer controls in the side-by-side layout.
        let footerInset = HomeView.composerBottomInset + MessageComposer.standardVerticalInset
            + (MessageComposer.controlHeight - Self.bottomBarHeight) / 2
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topLeading) {
                if showsContent {
                    menu
                        .offset(x: -layoutWidth * hiddenFraction)
                        .transition(slides ? .offset(x: -layoutWidth) : .opacity)
                }
            }
            .frame(maxHeight: .infinity, alignment: .topLeading)
            if showsContent {
                bottomBar.padding(.leading, leadingInset).padding(.trailing, Self.controlInset)
                    .padding(.top, 10).padding(.bottom, footerInset)
                    .offset(y: bottomBarTravel * hiddenFraction)
                    .transition(slides ? .offset(y: bottomBarTravel) : .opacity)
            }
        }
        .frame(width: layoutWidth)
        .onChange(of: session.ownership) { _, _ in
            branchEdit = nil; workspaceToDelete = nil
        }
        .modifier(ConversationActionPrompts(session: session, request: $chatAction))
        .sheet(item: $branchEdit) { edit in
            RenameItemSheet(title: "Rename branch", field: "Branch name", initialValue: edit.branch) { name in
                guard edit.owner == session.ownership else { throw MainsError.changedBackend }
                guard name != edit.branch else { return }
                try await session.manageWorkspace(edit.id, action: .renameBranch(expected: edit.branch, name: name))
            }
        }
        .confirmationDialog("Delete workspace?", isPresented: Binding(get: { workspaceToDelete != nil },
            set: { if !$0 { workspaceToDelete = nil } }), titleVisibility: .visible, presenting: workspaceToDelete) { target in
            Button("Delete workspace", role: .destructive) { manageWorkspace(target.workspace, .delete, owner: target.owner) }
        } message: { target in
            Text("This removes “\(target.workspace.name)” from Mains and keeps its checkout on your computer.")
        }
    }
    private var menu: some View {
        VStack(alignment: .leading, spacing: 0) {
            let closeSpace = overlayProgress == nil ? 0 : AppNavigationStyle.inlineToolbarHeight + 8
            header.padding(.leading, leadingInset).padding(.trailing, Self.controlInset + closeSpace)
                .padding(.top, headerTopInset).padding(.bottom, 21)
            GeometryReader { bounds in
                scrollingMenu(minHeight: bounds.size.height)
            }
        }
    }

    private func scrollingMenu(minHeight: CGFloat) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if session.pairing != nil {
                    shortcuts.padding(.bottom, 34)
                }
                if space?.mode == "developer", session.codeSidebarPreferences.byProject {
                    let list = session.codeSidebar
                    if let pinned = list.pinned { codeGroup(pinned) }
                    ForEach(list.sections) { codeGroup($0) }
                    if session.codeSectionsUnavailable {
                        Button("Retry loading sections") { Task { await session.refresh() } }
                            .font(.subheadline).frame(minHeight: 44)
                    }
                    codeHeading("Projects")
                    ForEach(list.projects) { codeGroup($0) }
                    if let recents = list.recents { codeGroup(recents) }
                    if list.projects.isEmpty && list.recents == nil { empty("No projects yet.") }
                } else if space?.mode == "developer" {
                    let codePins = pinnedChats
                    if !codePins.isEmpty {
                        sectionTitle("Pinned chats")
                        ForEach(codePins) { conversationRow($0) }
                    }
                    let pinned = session.workspaces.filter { $0.pinnedAt != nil }
                    let regular = session.workspaces.filter { $0.pinnedAt == nil }
                    if !pinned.isEmpty {
                        if regular.isEmpty {
                            codeHeading("Pinned workspaces")
                        } else {
                            sectionTitle(codePins.isEmpty ? "Pinned" : "Pinned workspaces").padding(.top, codePins.isEmpty ? 0 : 22)
                        }
                        ForEach(pinned) { workspaceRow($0) }
                    }
                    if !regular.isEmpty || pinned.isEmpty {
                        codeHeading("Workspaces").padding(.top, pinned.isEmpty && codePins.isEmpty ? 0 : 16)
                        if regular.isEmpty { empty("No workspaces yet.") }
                        ForEach(regular) { workspaceRow($0) }
                    }
                } else {
                    let pinned = pinnedChats
                    if !pinned.isEmpty {
                        sectionTitle("Pinned")
                        ForEach(pinned) { conversationRow($0) }
                    }
                    if !session.collections.isEmpty {
                        sectionTitle("Projects").padding(.top, pinned.isEmpty ? 0 : 22)
                        ForEach(session.collections) { collection in
                            collectionSection(collection)
                        }
                    }
                    let recent = recents
                    if !recent.isEmpty || pinned.isEmpty {
                        sectionTitle("Recents").padding(.top, session.collections.isEmpty && pinned.isEmpty ? 0 : 22)
                        if recent.isEmpty { empty("No chats yet.") }
                        ForEach(recent) { conversationRow($0) }
                    }
                }
            }
            .padding(.leading, leadingInset + menuInset)
            .padding(.trailing, Self.controlInset)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
            .overlay(alignment: .trailing) {
                if overlayProgress != nil {
                    // Keep the dismissal target inside the scroll view so drags still reach it.
                    Color.clear.frame(width: Self.controlInset).contentShape(.rect)
                        .onTapGesture(perform: closeDrawer)
                        .accessibilityHidden(true)
                }
            }
        }
        .pullToRefresh { await session.refresh() }
        .scrollIndicators(.hidden)
        .modifier(SidebarScrollFade())
        .id("\(session.ownership):\(space?.id ?? ""):\(space?.mode ?? ""):\(session.codeSidebarPreferences.byProject)")
    }
    private var shortcuts: some View {
        VStack(spacing: 0) {
            Button(action: openHome) {
                shortcutLabel("Home") {
                    RegistryIcon(token: "icon:home", size: shortcutIconSize, tint: .primary)
                }
            }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("openHome")
            TimelineView(.periodic(from: .now, by: 15)) { clock in
                let live = session.workInboxIsCurrent && session.isConnected
                let groups = session.displayedWorkInbox.groups(now: clock.date, live: live)
                let waitingCount = groups.needsYou.count
                let runningCount = live ? groups.running.count : 0
                Button(action: openWorkInbox) {
                    shortcutLabel("Activity") {
                        // Match the visible width of Home even though the tray uses a font size.
                        Image(systemName: "tray").font(.system(size: shortcutIconSize * 0.765, weight: .medium))
                    } trailing: {
                        HStack(spacing: 6) {
                            activityBadge(waitingCount, tint: .orange)
                            activityBadge(runningCount, tint: .blue)
                        }
                    }
                }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("openWorkInbox")
                    .accessibilityValue([
                        waitingCount > 0 ? "\(waitingCount) conversations need you" : nil,
                        runningCount > 0 ? "\(runningCount) running conversations" : nil
                    ].compactMap { $0 }.joined(separator: ", "))
            }
            Button(action: openAtlas) {
                shortcutLabel("Atlas") {
                    RegistryIcon(token: "icon:globe", size: shortcutIconSize, tint: .primary)
                }
            }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("openAtlas")
            Button(action: openMates) {
                shortcutLabel("Mates") {
                    // The vector has slightly larger margins than the other shortcut icons.
                    SidebarMateIcon(sidebarVisible: isVisible, size: shortcutIconSize * 1.05)
                }
            }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("openMates")
        }
    }
    private func shortcutLabel<Icon: View, Trailing: View>(_ title: String, @ViewBuilder icon: () -> Icon,
                                                           @ViewBuilder trailing: () -> Trailing = { EmptyView() }) -> some View {
        HStack(spacing: menuIconSpacing) {
            icon().frame(width: shortcutIconSize + 4, height: shortcutIconSize + 4).accessibilityHidden(true)
            Text(title).font(.title3.weight(.medium).width(.expanded))
            Spacer(minLength: 0)
            trailing()
        }
        .foregroundStyle(.primary)
        .padding(.vertical, 6)
        .frame(minHeight: 52)
        .contentShape(.rect)
    }
    @ViewBuilder private func activityBadge(_ count: Int, tint: Color) -> some View {
        if count > 0 {
            Text(count, format: .number).font(.caption.weight(.semibold)).monospacedDigit()
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(tint.opacity(0.15), in: .capsule).foregroundStyle(tint)
                .fixedSize().accessibilityHidden(true)
        }
    }
    private var header: some View {
        GeometryReader { geometry in
            let labeledWidth = 52 * CGFloat(modes.count + 1) + modeLabelWidth + 6
            HStack(spacing: 8) {
                Image("registry-mains-fill").renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 20, height: 20).foregroundStyle(.black)
                    .frame(width: Self.headerDiscSize, height: Self.headerDiscSize).background(Color(white: 0.92), in: .circle)
                    .frame(width: AppNavigationStyle.inlineToolbarHeight, height: AppNavigationStyle.inlineToolbarHeight).accessibilityLabel("Mains")
                    .accessibilityIdentifier("sidebarMainsLogo")
                modeSwitcher(showLabel: geometry.size.width >= labeledWidth && !dynamicTypeSize.isAccessibilitySize)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }.frame(height: AppNavigationStyle.inlineToolbarHeight)
        }.frame(height: AppNavigationStyle.inlineToolbarHeight)
    }
    private var bottomBar: some View {
        HStack(spacing: 8) {
            Button(action: startConversation) {
                HStack(spacing: 7) {
                    Image(systemName: "square.and.pencil")
                    Text("New").lineLimit(1).minimumScaleFactor(0.8)
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color(.systemBackground))
                .padding(.horizontal, 16).frame(height: 44)
                .background(Color.primary, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(ChatPressStyle()).disabled(space == nil)
            .accessibilityLabel("New Chat")
            .accessibilityIdentifier("sidebarNewChat")
            Spacer(minLength: 0)
            HStack(spacing: 0) {
                utilityButton("Search", symbol: "magnifyingglass", identifier: "sidebarSearch", action: search)
                utilityButton("Settings", symbol: "gearshape", identifier: "openSettings", action: settings)
            }
            .background(alignment: .center) {
                Color.clear.modifier(GlassSurface(radius: 22, interactive: false))
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .frame(height: Self.bottomBarHeight)
    }
    private func utilityButton(_ title: LocalizedStringKey, symbol: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 18))
                .frame(width: Self.utilityControlWidth, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(ChatPressStyle())
        .accessibilityLabel(title).accessibilityIdentifier(identifier)
    }
    private func modeSwitcher(showLabel: Bool) -> some View {
        HStack(spacing: 8) {
            ForEach(modes, id: \.self) { mode in
                let selected = space?.mode == mode
                Button { chooseMode(mode) } label: {
                    GlassSelectionTab(title: Experience.label(mode), selected: selected,
                                      showLabel: showLabel && selected, selection: modeSelection) {
                        RegistryIcon(token: "icon:\(mode == "developer" ? "code" : mode == "work" ? "bag" : "chat")",
                                     size: 22, tint: selected ? .primary : .primary.opacity(0.8))
                    }
                }
                .buttonStyle(ChatPressStyle())
                .disabled(session.sending)
                .accessibilityLabel(Experience.label(mode)).accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("sidebarMode-\(mode)")
            }
        }
        .fixedSize(horizontal: true, vertical: false)
        .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.94), value: space?.mode)
        .accessibilityElement(children: .contain).accessibilityLabel("Mode")
    }
    private func chooseMode(_ mode: String) {
        guard space?.mode != mode else { return }
        do { try session.beginNewChat(mode: mode) }
        catch { session.actionError = error.localizedDescription }
    }
    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.footnote.weight(.semibold).width(.expanded)).foregroundStyle(.secondary)
            .padding(.bottom, 6).accessibilityAddTraits(.isHeader)
    }

    private func codeHeading(_ title: String) -> some View {
        HStack(spacing: 4) {
            sectionTitle(title).padding(.top, 6)
            Spacer(minLength: 0)
            Menu {
                Picker("Sidebar view", selection: Binding(get: { session.codeSidebarPreferences.byProject },
                                                          set: { session.setChatsByProject($0) })) {
                    Label("Workspaces", systemImage: "folder").tag(false)
                    Label("Chats by project", systemImage: "bubble.left.and.bubble.right").tag(true)
                }.pickerStyle(.inline)
            } label: {
                RegistryIcon(token: "sidebar-filter", fallback: "line.3.horizontal.decrease", size: 19, tint: .primary)
                    .frame(width: 32, height: 32)
                    .background(session.codeSidebarPreferences.byProject ? Color.primary.opacity(0.10) : .clear, in: .circle)
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            .accessibilityLabel("Sidebar view")
            .accessibilityValue(session.codeSidebarPreferences.byProject ? "Chats by project" : "Workspaces")
            .accessibilityIdentifier("codeSidebarView")
        }
    }

    private func codeGroup(_ group: CodeChatGroup) -> some View {
        CodeSidebarGroup(session: session, group: group, isVisible: isVisible, chatAction: $chatAction,
                         openConversation: openConversation, openWorkspace: openWorkspace)
    }
    private func empty(_ title: String) -> some View { Text(title).font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 8) }
    private func collectionSection(_ collection: ProjectCollection) -> some View {
        let open = !collapsed.contains(collection.id)
        let inside = unpinnedChats.filter { $0.collectionId == collection.id }
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Button { openProject(collection.id) } label: {
                    HStack(spacing: menuIconSpacing) {
                        RegistryIcon(token: collection.icon, fallbackAsset: folderAsset, size: menuIconSize)
                            .frame(width: menuIconWidth)
                        Text(collection.name).fontWidth(.expanded).foregroundStyle(.primary).lineLimit(1)
                    }
                    .font(.body).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
                }
                .accessibilityIdentifier("openProject-\(collection.id)")
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                        if open { collapsed.insert(collection.id) } else { collapsed.remove(collection.id) }
                    }
                } label: {
                    RegistryIcon(token: "tool-arrow-up", size: 16)
                        .rotationEffect(.degrees(open ? 180 : 90))
                        .frame(width: 44, height: 44).contentShape(.rect)
                }
                .accessibilityLabel("\(collection.name), \(open ? "expanded" : "collapsed")")
                .accessibilityHint(open ? "Hide project chats" : "Show project chats")
                .accessibilityIdentifier("collection-\(collection.id)")
            }.buttonStyle(.plain)
            if open {
                if inside.isEmpty { empty("No chats yet.").padding(.leading, menuIconWidth + menuIconSpacing).padding(.bottom, 6) }
                ForEach(inside) { run in conversationRow(run).padding(.leading, menuIconWidth + menuIconSpacing) }
            }
        }
    }
    private func conversationRow(_ run: Conversation) -> some View {
        Button { openConversation(run.id) } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(run.displayTitle).foregroundStyle(.primary).lineLimit(1)
                    ProviderMarks(ids: run.providerIDs, size: 16)
                }
                Spacer(minLength: 4)
                if run.isActive { Circle().fill(Provider.accent(run.providerId)).frame(width: 6, height: 6) }
                if run.isReplica == true { BridgeIcon() }
            }.font(.body).frame(minHeight: 44).contentShape(.rect)
        }.buttonStyle(.plain).accessibilityIdentifier("conversation-\(run.id)")
            .accessibilityValue(run.isReplica == true ? "Read-only, synced through Bridge" : run.pinnedAt != nil ? "Pinned" : "")
            .contextMenu { ConversationMenuActions(session: session, run: run, request: $chatAction) }
    }

    private func workspaceRow(_ workspace: Workspace) -> some View {
        Button { openWorkspace(workspace.id) } label: {
            HStack(spacing: 8) {
                WorkspaceLabel(session: session, workspace: workspace,
                               iconColumnWidth: menuIconWidth, iconSpacing: menuIconSpacing,
                               iconSize: menuIconSize, fallbackIconAsset: folderAsset,
                               nameFont: .body.width(.expanded))
                if session.pendingWorkspaceAction?.workspaceID == workspace.id, session.pendingWorkspaceAction?.status == .sending {
                    ProgressView().controlSize(.small).accessibilityLabel("Updating workspace")
                }
            }.padding(.vertical, 10).frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("workspace-\(workspace.id)")
        .accessibilityValue(workspace.pinnedAt != nil ? "Pinned" : "")
        .contextMenu {
            if workspace.isReplica != true && session.supportsWorkspaceManagement {
                workspaceMenu(workspace)
            }
        }
    }

    @ViewBuilder private func workspaceMenu(_ workspace: Workspace) -> some View {
        let pinned = workspace.pinnedAt != nil
        Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
            manageWorkspace(workspace, .setPinned(!pinned))
        }.disabled(!session.canManageWorkspace(workspace.id, action: .setPinned(!pinned)))
            .accessibilityIdentifier("pinWorkspace")
        if let branch = session.gitStates.first(where: { $0.workspaceId == workspace.id })?.branch, branch != "HEAD" {
            Button("Rename branch", systemImage: "pencil") {
                branchEdit = BranchEdit(id: workspace.id, branch: branch, owner: session.ownership)
            }.disabled(!session.canManageWorkspace(workspace.id, action: .renameBranch(expected: branch, name: branch)))
                .accessibilityIdentifier("renameWorkspaceBranch")
        }
        Button("New worktree", systemImage: "plus") { manageWorkspace(workspace, .newWorktree) }
            .disabled(!session.canManageWorkspace(workspace.id, action: .newWorktree))
            .accessibilityIdentifier("newWorkspaceWorktree")
        Divider()
        Button("Archive", systemImage: "archivebox") { manageWorkspace(workspace, .archive) }
            .disabled(!session.canManageWorkspace(workspace.id, action: .archive))
            .accessibilityIdentifier("archiveWorkspace")
        Button(role: .destructive) {
            workspaceToDelete = WorkspaceDeletion(workspace: workspace, owner: session.ownership)
        } label: {
            Label { Text("Delete") } icon: {
                Image(uiImage: (UIImage(systemName: "trash") ?? UIImage())
                    .withTintColor(.systemRed, renderingMode: .alwaysOriginal))
                    .renderingMode(.original)
            }
        }
        .disabled(!session.canManageWorkspace(workspace.id, action: .delete))
        .accessibilityIdentifier("deleteWorkspace")
    }

    private func manageWorkspace(_ workspace: Workspace, _ action: WorkspaceAction, owner: Int? = nil) {
        let owner = owner ?? session.ownership
        Task {
            guard owner == session.ownership else { return }
            do { try await session.manageWorkspace(workspace.id, action: action) }
            catch {
                if owner == session.ownership && session.pendingWorkspaceAction?.status != .uncertain {
                    session.actionError = error.localizedDescription
                }
            }
        }
    }
}

private struct SidebarMateIcon: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let sidebarVisible: Bool
    let size: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pose = Pose()

    private struct Pose {
        var rotation: Double = 0
        var offset: CGFloat = 0
        var verticalScale: CGFloat = 1
    }

    private static let reactions = [
        Pose(rotation: -11), Pose(rotation: 11), Pose(offset: -4), Pose(offset: 1, verticalScale: 0.84)
    ]

    var body: some View {
        let animate = sidebarVisible && !reduceMotion
        let currentPose = animate ? pose : Pose()
        RegistryIcon(token: "icon:assistant-steps", size: size, tint: .primary)
            .scaleEffect(x: 1, y: currentPose.verticalScale)
            .rotationEffect(.degrees(currentPose.rotation))
            .offset(y: currentPose.offset)
            .task(id: animate) {
                withAnimation(nil) { pose = Pose() }
                guard animate, let reaction = Self.reactions.randomElement() else { return }
                // Let the drawer uncover the icon before playing the reaction.
                try? await Task.sleep(for: .milliseconds(180))
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.16)) { pose = reaction }
                try? await Task.sleep(for: .milliseconds(160))
                guard !Task.isCancelled else { return }
                withAnimation(.spring(response: 0.28, dampingFraction: 0.72)) { pose = Pose() }
            }
    }
}

private struct SidebarScrollFade: ViewModifier {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    var axis: Axis = .vertical
    private struct Edges: Equatable {
        var start = false
        var end = false
    }
    @State private var edges = Edges()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Edges.self) { geometry in
                let start = axis == .vertical ? -geometry.contentInsets.top : -geometry.contentInsets.leading
                let end = max(start, axis == .vertical
                    ? geometry.contentSize.height - geometry.containerSize.height + geometry.contentInsets.bottom
                    : geometry.contentSize.width - geometry.containerSize.width + geometry.contentInsets.trailing)
                let offset = axis == .vertical ? geometry.contentOffset.y : geometry.contentOffset.x
                let overflows = end > start + 1
                return Edges(start: overflows && offset > start + 1, end: overflows && offset < end - 1)
            } action: { _, next in edges = next }
            .mask {
                GeometryReader { geometry in
                    let horizontal = axis == .horizontal
                    let length = horizontal ? geometry.size.width : geometry.size.height
                    let fade = min((horizontal ? 16 : 24) / max(length, 1), 0.5)
                    LinearGradient(stops: [
                        .init(color: edges.start ? .clear : .white, location: 0),
                        .init(color: .white, location: fade),
                        .init(color: .white, location: 1 - fade),
                        .init(color: edges.end ? .clear : .white, location: 1)
                    ], startPoint: horizontal ? .leading : .top, endPoint: horizontal ? .trailing : .bottom)
                    // Keep horizontal overflow bounded, with room for native press feedback.
                    .padding(.vertical, horizontal ? -12 : 0)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: edges)
    }
}

struct WorkspaceLabel: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let workspace: Workspace
    var iconColumnWidth: CGFloat? = nil
    var iconSpacing: CGFloat = 9
    var iconSize: CGFloat = 17
    var fallbackIconAsset: String? = nil
    var nameFont: Font = .body
    var body: some View {
        let project = session.projects.first { $0.id == workspace.projectId }
        let git = session.gitStates.first { $0.workspaceId == workspace.id }
        HStack(alignment: .top, spacing: iconSpacing) {
            RegistryIcon(token: project?.icon, fallbackAsset: fallbackIconAsset, size: iconSize)
                .frame(width: iconColumnWidth).padding(.top, 3)
            VStack(alignment: .leading, spacing: 4) {
                Text(workspace.name).font(nameFont).foregroundStyle(.primary).lineLimit(1)
                Text(git?.branch ?? (workspace.isReplica == true ? "Read only" : "No branch"))
                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if workspace.isReplica == true { BridgeIcon() }
        }.contentShape(.rect)
    }
}

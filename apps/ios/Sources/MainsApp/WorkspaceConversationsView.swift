import SwiftUI

struct ConversationListRow: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: String
    let detail: String
    var detailColor = Color(.tertiaryLabel)
    var providerIDs: [String] = []
    var pinned = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.body.weight(.medium)).foregroundStyle(.primary)
                .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 5) {
                if pinned { Text("Pinned ·") }
                if !providerIDs.isEmpty {
                    ProviderMarks(ids: providerIDs, size: 16)
                    Text("·").accessibilityHidden(true)
                }
                Text(detail)
            }
            .font(.caption).monospacedDigit().foregroundStyle(detailColor)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4).padding(.vertical, 16).contentShape(.rect)
    }
}

struct SearchView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    enum Destination {
        case route(AppRoute)
        case workspace(String)
    }
    let session: BackendSession
    let isPresented: Bool
    let finish: (Destination?, Animation) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var query = ""
    @FocusState private var searching: Bool
    @State private var keyboardInset: CGFloat = 0
    @State private var keyboardAnimation: Animation?
    @State private var dismissal: Dismissal?
    @State private var followsKeyboardOnClose = false

    private struct Dismissal { let destination: Destination? }
    private var addsSlide: Bool { !isPresented && !reduceMotion && !followsKeyboardOnClose }
    private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var conversations: [Conversation] {
        guard !needle.isEmpty else { return [] }
        return Array(session.conversations.filter { run in
            run.displayTitle.localizedCaseInsensitiveContains(needle) || session.collections.first { $0.id == run.collectionId }?.name.localizedCaseInsensitiveContains(needle) == true
        }.prefix(50))
    }
    private var workspaces: [Workspace] {
        guard !needle.isEmpty else { return [] }
        // A new chat can't start in a workspace that runs on another computer.
        return session.workspaces.filter { $0.isReplica != true }.filter { workspace in
            workspace.name.localizedCaseInsensitiveContains(needle) || session.gitStates.first { $0.workspaceId == workspace.id }?.branch?.localizedCaseInsensitiveContains(needle) == true
        }
    }
    @State private var hits: [ConversationSearchHit] = []
    @State private var nextCursor: ConversationSearchCursor?
    @State private var loading = false
    @State private var searchError: String?
    @State private var resultQuery = ""
    @State private var requestID = UUID()
    private struct SearchIdentity: Hashable { let query: String; let owner: Int; let connected: Bool; let active: Bool }
    private var searchIdentity: SearchIdentity { SearchIdentity(query: needle, owner: session.ownership, connected: session.isConnected, active: isPresented) }
    private var visibleHits: [ConversationSearchHit] { resultQuery == needle ? hits : [] }
    private var visibleError: String? { resultQuery == needle ? searchError : nil }
    private var savedOnly: Bool { !session.isConnected || visibleError != nil }
    private var hasNoResults: Bool {
        !loading && resultQuery == needle && visibleHits.isEmpty && workspaces.isEmpty &&
            (!savedOnly || conversations.isEmpty) && visibleError == nil
    }

    var body: some View {
        GeometryReader { viewport in
            searchSurface
                .padding(.bottom, keyboardInset)
                .animation(keyboardAnimation, value: keyboardInset)
                .background {
                    Color(.systemBackground).ignoresSafeArea().opacity(isPresented ? 1 : 0)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { notification in
                    guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
                    moveKeyboard(to: overlap(with: frame, in: viewport.frame(in: .global)), notification: notification)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
                    moveKeyboard(to: 0, notification: notification)
                }
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .toolbar(.hidden, for: .navigationBar)
        .task(id: isPresented) { searching = isPresented }
        .task(id: dismissal != nil) {
            guard dismissal != nil else { return }
            // Focus can be interrupted without a keyboard hide notification.
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            finishDismissal()
        }
        .task(id: searchIdentity) { await search(debounce: true) }
        .onDisappear { requestID = UUID() }
        .accessibilityAction(.escape) { dismiss() }
    }

    private var searchSurface: some View {
        ZStack {
            if needle.isEmpty {
                VStack(spacing: 16) {
                    EmptyStateIllustration(artwork: .search)
                    Text("Search chats, messages and workspaces").font(.subheadline).foregroundStyle(Color(.secondaryLabel))
                }
                .multilineTextAlignment(.center)
                .offset(y: addsSlide ? 28 : 0)
                .padding(24)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if hasNoResults {
                EmptyStateLayout {
                    if savedOnly {
                        Text("Showing chats and messages saved on this iPhone.")
                            .font(.footnote).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 16).padding(.top, 28)
                    }
                } content: {
                    EmptyStateView(artwork: .search, title: "No results found")
                }
                .scrollDismissesKeyboard(.interactively)
                .pullToRefresh { await session.refresh(); await search() }
            } else {
                ScrollView {
                    TimelineView(.periodic(from: .now, by: 60)) { clock in
                        LazyVStack(alignment: .leading, spacing: 0) {
                            if savedOnly {
                                Text(visibleError ?? "Showing chats and messages saved on this iPhone.")
                                    .font(.footnote).foregroundStyle(.secondary).padding(.vertical, 12)
                                if visibleError != nil { Button("Try again") { Task { await search() } }.disabled(!session.isConnected || loading) }
                                if !conversations.isEmpty { sectionTitle("Saved chats") }
                                ForEach(conversations.filter { run in !visibleHits.contains { $0.runId == run.id } }) { run in
                                    Button { dismiss(to: .route(.conversation(run.id))) } label: {
                                        resultRow(title: run.displayTitle, context: place(of: run), snippet: nil, date: run.updatedAt, now: clock.date)
                                    }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("search-run-\(run.id)")
                                }
                            }
                            if loading && visibleHits.isEmpty || resultQuery != needle {
                                ContentSkeleton(label: "Searching conversations and messages…")
                            }
                            if !visibleHits.isEmpty { sectionTitle(savedOnly ? "Saved messages" : "Chats and messages") }
                            ForEach(visibleHits) { hit in
                                Button {
                                    if let cursor = hit.messageCursor { dismiss(to: .route(.searchMessage(hit.runId, cursor))) }
                                    else { dismiss(to: .route(.conversation(hit.runId))) }
                                } label: {
                                    resultRow(title: hit.title, context: [hit.context, Experience.label(hit.mode)].compactMap { $0 }.joined(separator: " · "),
                                              snippet: hit.snippet, date: Date(timeIntervalSince1970: hit.updatedAt / 1000), now: clock.date)
                                }.buttonStyle(ChatPressStyle()).accessibilityIdentifier("search-run-\(hit.runId)")
                            }
                            if !savedOnly && nextCursor != nil && resultQuery == needle {
                                Button("More results") { Task { await loadMore() } }
                                    .font(.subheadline).frame(maxWidth: .infinity, minHeight: 44).disabled(loading)
                                    .accessibilityIdentifier("loadMoreSearchResults")
                            }
                            if !workspaces.isEmpty {
                                sectionTitle("Workspaces").padding(.top, 16)
                                ForEach(workspaces) { workspace in
                                    Button { dismiss(to: .workspace(workspace.id)) } label: { WorkspaceLabel(session: session, workspace: workspace).padding(.vertical, 10) }
                                        .buttonStyle(ChatPressStyle()).accessibilityIdentifier("search-workspace-\(workspace.id)")
                                }
                            }
                        }.padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 24)
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .pullToRefresh { await session.refresh(); await search() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .opacity(isPresented ? 1 : 0)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            searchBar
                .offset(y: addsSlide ? 68 : 0)
                .opacity(isPresented ? 1 : 0)
        }
    }

    private func dismiss(to destination: Destination? = nil) {
        guard isPresented, dismissal == nil else { return }
        dismissal = Dismissal(destination: destination)
        searching = false
        if keyboardInset == 0 { finishDismissal() }
    }

    private func finishDismissal(keyboardDuration: TimeInterval? = nil) {
        guard let dismissal else { return }
        self.dismissal = nil
        followsKeyboardOnClose = keyboardDuration != nil
        let duration = reduceMotion ? 0.18 : keyboardDuration ?? 0.32
        finish(dismissal.destination, .easeInOut(duration: duration > 0 ? duration : 0.32))
    }

    private func overlap(with screenFrame: CGRect, in viewport: CGRect) -> CGFloat {
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive && $0.keyWindow != nil }?.keyWindow
        let frame = window.map { $0.convert(screenFrame, from: $0.screen.coordinateSpace) } ?? screenFrame
        // A floating keyboard doesn't reserve the bottom of the search surface.
        guard frame.maxY >= viewport.maxY, frame.width >= viewport.width * 0.9 else { return 0 }
        return max(0, viewport.maxY - frame.minY)
    }

    private func moveKeyboard(to inset: CGFloat, notification: Notification) {
        guard isPresented, searching || inset == 0 || keyboardInset > 0 else { return }
        let transition = KeyboardTransition(notification)
        // Use one animated inset so the field and the centered illustration move through the same layout.
        keyboardAnimation = transition.animation(duration: transition.duration)
        keyboardInset = inset
        if inset == 0, dismissal != nil { finishDismissal(keyboardDuration: transition.duration) }
    }
    private func resultRow(title: String, context: String, snippet: String?, date: Date, now: Date) -> some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.body).foregroundStyle(.primary).lineLimit(1)
                Text(context).font(.footnote).foregroundStyle(Color(.secondaryLabel)).lineLimit(1)
                if let snippet, !snippet.isEmpty { Text(snippet).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            Text(compactRelativeAge(date, now: now)).font(.caption).monospacedDigit().foregroundStyle(Color(.secondaryLabel)).fixedSize(horizontal: true, vertical: false)
        }.padding(.vertical, 10).contentShape(.rect)
    }
    private func search(debounce: Bool = false) async {
        guard isPresented else { return }
        let ticket = UUID(), query = needle, owner = session.ownership
        requestID = ticket; resultQuery = query; hits = []; nextCursor = nil; searchError = nil; loading = false
        guard !query.isEmpty else { return }
        loading = true
        defer { if requestID == ticket { loading = false } }
        do {
            if debounce { try await Task.sleep(for: .milliseconds(300)) }
            let page: ConversationSearchPage
            if session.isConnected { page = try await session.searchConversations(query) }
            else { page = ConversationSearchPage(items: await session.searchSavedConversations(query), nextCursor: nil) }
            try Task.checkCancellation()
            guard requestID == ticket, needle == query, owner == session.ownership else { return }
            hits = page.items; nextCursor = page.nextCursor
        } catch {
            if !Task.isCancelled, requestID == ticket, owner == session.ownership {
                let local = await session.searchSavedConversations(query)
                guard !Task.isCancelled, requestID == ticket, needle == query, owner == session.ownership else { return }
                hits = local
                searchError = "Couldn’t search the computer. Reconnect or update Mains on your computer, then try again."
            }
        }
    }
    private func loadMore() async {
        guard !loading, resultQuery == needle, let cursor = nextCursor else { return }
        let ticket = requestID, query = needle, owner = session.ownership
        loading = true
        defer { if requestID == ticket { loading = false } }
        do {
            let page = try await session.searchConversations(query, cursor: cursor)
            try Task.checkCancellation()
            guard requestID == ticket, needle == query, owner == session.ownership else { return }
            let existing = Set(hits.map(\.runId))
            hits.append(contentsOf: page.items.filter { !existing.contains($0.runId) }); nextCursor = page.nextCursor
        } catch { if !Task.isCancelled, requestID == ticket, owner == session.ownership { searchError = "More results couldn’t load. Try the search again." } }
    }
    private var searchBar: some View {
        let height = MessageComposer.compactControlHeight
        return HStack(spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 18)).foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("Search", text: $query)
                    .font(.body).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.search).focused($searching).tint(.blue)
                    .onSubmit { searching = false }
                    .accessibilityIdentifier("globalSearchInput")
                if !query.isEmpty {
                    Button { query = ""; searching = true } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: 15)).foregroundStyle(.secondary)
                            .frame(width: 28, height: 44).contentShape(.rect)
                    }.buttonStyle(ChatPressStyle()).accessibilityLabel("Clear search").accessibilityIdentifier("clearGlobalSearch")
                }
            }.padding(.leading, 16).padding(.trailing, query.isEmpty ? 16 : 8)
                .frame(height: height).modifier(GlassSurface(radius: height / 2))
            RoundControl(symbol: "xmark", label: "Close search", size: height, iconSize: 18) { dismiss() }
                .accessibilityIdentifier("closeGlobalSearch")
        }.padding(.horizontal, 16).padding(.vertical, 8)
    }
    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.subheadline.weight(.semibold).width(.expanded)).padding(.top, 20).padding(.bottom, 8)
    }
    private func place(of run: Conversation) -> String {
        let workspace = session.workspaces.first { $0.id == run.workspaceId }?.name
        let collection = session.collections.first { $0.id == run.collectionId }?.name
        return [workspace ?? collection, Experience.label(run.mode)].compactMap { $0 }.joined(separator: " · ")
    }
}

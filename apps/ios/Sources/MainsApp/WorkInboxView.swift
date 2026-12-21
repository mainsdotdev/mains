import SwiftUI

struct WorkInboxView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let openConversation: (String) -> Void
    let openSettings: () -> Void
    @Environment(\.calendar) private var calendar

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { clock in
            let snapshot = session.displayedWorkInbox
            let live = session.isConnected && session.workInboxIsCurrent
            let groups = snapshot.groups(now: clock.date, live: live)
            Group {
                if groups.isEmpty && (!session.isConnected || !session.workInboxLoading && session.workInboxError == nil) {
                    EmptyStateLayout {
                        PageTitle("Activity")
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 20).padding(.top, 8)
                        if snapshot.isLimited { limitNotice }
                    } content: {
                        if session.isConnected {
                            EmptyStateView(artwork: .activity, title: live ? "You're all caught up" : "No saved activity",
                                description: Text(live ? "Requests and running work appear here. Finished work stays for 24 hours." : "Connect to your computer to see what needs you."))
                                .accessibilityIdentifier("workInboxEmpty")
                        } else {
                            DisconnectedState(message: "Connect to your computer to check requests and see recent activity.", openSettings: openSettings)
                        }
                    }
                } else {
                    inboxList(groups, now: clock.date, live: live, isLimited: snapshot.isLimited)
                }
            }
            .background(Color(.systemBackground))
            .navigationHeaderFade()
            .scrollingNavigationTitle("Activity")
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("workInboxList")
        }
        .toolbar(.visible, for: .navigationBar)
        .pullToRefresh { await session.refreshWorkInbox() }
    }

    private func inboxList(_ groups: WorkInboxGroups, now: Date, live: Bool, isLimited: Bool) -> some View {
        let finishedByDay = Dictionary(grouping: groups.finished) { calendar.startOfDay(for: $0.run.updatedAt) }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                PageTitle("Activity")
                if !session.isConnected {
                    DisconnectedState(message: "Showing saved activity. Connect for updates.", openSettings: openSettings)
                } else if let error = session.workInboxError {
                    VStack(alignment: groups.isEmpty ? .center : .leading, spacing: 4) {
                        Text(error).font(.footnote).foregroundStyle(.secondary)
                        Button("Try again") { Task { await session.refreshWorkInbox() } }.font(.footnote.weight(.medium))
                    }
                    .padding(.vertical, 4)
                    .frame(maxWidth: .infinity, alignment: groups.isEmpty ? .center : .leading)
                } else if session.workInboxLoading && !live && groups.isEmpty {
                    ContentSkeleton(label: "Checking your work…")
                }

                inboxSection("Needs you", items: groups.needsYou, kind: .waiting, now: now, live: live)
                inboxSection("Running", items: groups.running, kind: .running, now: now, live: live)
                inboxSection("Needs attention", items: groups.failed, kind: .failed, now: now, live: live)
                ForEach(finishedByDay.keys.sorted(by: >), id: \.self) { day in
                    inboxSection(activityDay(day, now: now), items: finishedByDay[day] ?? [], kind: .finished, now: now, live: live)
                }

                if isLimited { limitNotice }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 24)
        }
    }

    private var limitNotice: some View {
        Text("Showing up to 100 conversations, with requests and running work first. Older chats are available in Search.")
            .font(.footnote).foregroundStyle(.secondary)
    }

    private func activityDay(_ day: Date, now: Date) -> LocalizedStringKey {
        if calendar.isDate(day, inSameDayAs: now) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(day, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        return "\(day, format: .dateTime.weekday(.wide))"
    }

    @ViewBuilder
    private func inboxSection(_ title: LocalizedStringKey, items: [WorkInboxItem], kind: WorkInboxRow.Kind, now: Date, live: Bool) -> some View {
        if !items.isEmpty {
            GroupedListSection(title, count: items.count) {
                ForEach(items) { item in
                    WorkInboxRow(session: session, item: item, kind: kind, now: now, live: live) { openConversation(item.id) }
                        .groupedListRowSeparator(visible: item.id != items.last?.id)
                }
            }
        }
    }
}

private struct WorkInboxRow: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    enum Kind { case waiting, running, failed, finished }
    let session: BackendSession
    let item: WorkInboxItem
    let kind: Kind
    let now: Date
    let live: Bool
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var run: Conversation { item.run }
    private var providerIDs: [String] {
        if run.previousProviderIds == nil,
           let detail = session.conversations.first(where: { $0.id == run.id && $0.target == run.target }) {
            return detail.providerIDs
        }
        return run.providerIDs
    }
    private var showsStop: Bool { live && run.isActive && !run.isReadOnly }
    private var status: String {
        if kind == .waiting { return item.requestCount == 1 ? (item.hasQuestion ? "Answer needed" : "Approval needed") : "\(item.requestCount) requests waiting" }
        let label = kind == .running ? (run.status == "queued" ? "Queued" : "Running") : kind == .failed ? "Failed" : run.status == "canceled" ? "Stopped" : "Completed"
        return live ? label : "Last known: \(label.lowercased())"
    }
    private var symbol: String {
        switch kind {
        case .waiting: item.hasQuestion ? "questionmark.bubble" : "hand.raised"
        case .running: "circle.dotted"
        case .failed: "exclamationmark.circle"
        case .finished: run.status == "canceled" ? "stop.circle" : "checkmark.circle"
        }
    }
    private var tint: Color {
        switch kind {
        case .waiting, .failed: .orange
        case .running: Provider.accent(run.providerId)
        case .finished: .secondary
        }
    }
    private var projectName: String? {
        let target = session.workspaces.first { $0.id == run.workspaceId }?.name ?? session.collections.first { $0.id == run.collectionId }?.name
        guard let name = target?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        return name
    }

    var body: some View {
        if showsStop {
            HStack(spacing: 8) {
                openButton
                stopButton
            }
            .groupedListRowLayout()
        } else {
            openButton
        }
    }

    private var openButton: some View {
        Button(action: open) {
            if showsStop {
                rowLabel.frame(minHeight: 44).contentShape(.rect)
            } else {
                rowLabel.groupedListRowLayout()
            }
        }
        .buttonStyle(.plain).accessibilityIdentifier("inboxRun-\(run.id)")
        .accessibilityLabel([run.displayTitle, providerIDs.map(Provider.name).joined(separator: ", "), projectName, status, compactRelativeAge(run.updatedAt, now: now), run.isReplica == true ? "Read-only · another computer" : nil].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(kind == .waiting ? "Open conversation to review and answer" : "Open conversation")
    }

    private var rowLabel: some View {
        HStack(spacing: 10) {
            GroupedListRowIcon(symbol: symbol).foregroundStyle(tint)
            VStack(alignment: .leading, spacing: 3) {
                Text(run.displayTitle).foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                HStack(spacing: 5) {
                    Text([compactRelativeAge(run.updatedAt, now: now), projectName].compactMap { $0 }.joined(separator: " · "))
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    if run.isReplica == true { Image(systemName: "lock.fill") }
                }
                .font(.footnote).foregroundStyle(.secondary)
                if dynamicTypeSize.isAccessibilitySize {
                    ProviderMarks(ids: providerIDs, size: 19)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !dynamicTypeSize.isAccessibilitySize {
                ProviderMarks(ids: providerIDs, size: 19)
            }
            if !showsStop {
                GroupedListRowIcon(symbol: "chevron.right").foregroundStyle(.primary)
            }
        }
        .font(.body)
    }

    private var stopButton: some View {
        Button {
            let owner = session.ownership
            Task {
                guard session.canStopInboxRun(run.id) else { return }
                do { try await session.stop(run.id) }
                catch { if owner == session.ownership { session.actionError = error.localizedDescription } }
            }
        } label: {
            Image(systemName: "stop.fill").font(.system(size: 10))
                .opacity(session.stoppingRunID == run.id ? 0.5 : 1)
                .frame(width: 36, height: 36).modifier(GlassSurface(radius: 18))
                .frame(width: 44, height: 44).contentShape(.circle)
        }
        .buttonStyle(.borderless)
        .disabled(!session.canStopInboxRun(run.id)).accessibilityLabel("Stop \(run.displayTitle)")
        .accessibilityIdentifier("inboxStop-\(run.id)")
    }
}

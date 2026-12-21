import SwiftUI

struct OpenMateAssignmentAction {
    let session: BackendSession
    let runID: String
    @Binding var task: MateAssignmentLink?
    @Binding var profile: MateInfoProfile?

    @MainActor func callAsFunction(_ link: MateAssignmentLink) {
        guard link.runID == runID, session.viewingRunID == runID, session.isConnected,
              task == nil, profile == nil else { return }
        task = link
    }
}

extension EnvironmentValues {
    @Entry var mateChatTint: Color? = nil
    @Entry var openMateAssignment: OpenMateAssignmentAction? = nil
    @Entry var solidChatNotices = false
}

struct ChatPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.55 : 1) }
}

struct ChatMessage: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let row: TranscriptRow
    let providerID: String
    var readContent: ((Int) -> Void)? = nil
    var isMate = false
    var openSubagents: () -> Void = {}
    var forkRunID: String? = nil
    var fork: () -> Void = {}
    var fullText: String? = nil
    @Environment(\.openVoiceConversation) private var openVoiceConversation
    @Environment(\.mateChatTint) private var mateTint
    @Environment(\.promptHandoffRowID) private var promptHandoffRowID
    @Environment(ActionToast.self) private var actionToast: ActionToast?
    private var isPreview: Bool { row.deferredArtifactID != nil && fullText == nil }
    var body: some View {
        VStack(alignment: row.kind == .prompt ? .trailing : .leading, spacing: row.kind == .response ? 4 : 10) {
            switch row.kind {
            case .prompt:
                if let provider = row.promptProvider, let from = provider.handoffFrom {
                    ContextHandoffNotice(from: from, to: provider.current)
                }
                if !row.pendingAttachments.isEmpty { PendingPromptAttachments(attachments: row.pendingAttachments) }
                else if !row.media.isEmpty { ChatMediaGallery(session: session, media: row.media, prompt: true) }
                if !row.text.isEmpty {
                    PromptBubble(text: row.text, skills: row.contextSkills, fill: Provider.accent(row.promptProvider?.current.providerID ?? providerID),
                                 isHandoffDestination: row.id == promptHandoffRowID)
                        .accessibilityIdentifier(row.id)
                }
                if row.delivery == .uncertain {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.circle")
                        Text("Delivery unconfirmed")
                    }.font(.caption).foregroundStyle(.secondary).frame(height: 18).padding(.trailing, 4)
                }
            case .response:
                if let task = row.mateTask {
                    MateTaskCard(session: session, link: task)
                    if !row.media.isEmpty { ChatMediaGallery(session: session, media: row.media) }
                } else if !row.mateQuestions.isEmpty {
                    MateQuestionBubble(entries: row.mateQuestions, providerID: providerID)
                        .accessibilityIdentifier(row.id)
                } else if let task = row.voiceTask {
                    Button { openVoiceConversation(task.id) } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "bubble.left")
                            Text(task.title).font(.subheadline.weight(.medium)).lineLimit(2)
                            Spacer(minLength: 8)
                            Image(systemName: "arrow.up.right").font(.caption)
                        }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 18))
                    }.buttonStyle(ChatPressStyle()).accessibilityLabel("Open working chat: " + task.title)
                        .accessibilityIdentifier("voiceTask-" + task.id)
                } else {
                    if !row.mateSetupTurns.isEmpty {
                        MateSetupHistory(turns: row.mateSetupTurns, tint: mateTint ?? Provider.accent(providerID))
                            .padding(.bottom, 12)
                    }
                    ChatMessageBody(text: fullText ?? row.text).equatable()
                        .padding(isMate ? 14 : 0)
                        .background(alignment: .center) {
                            if isMate { RoundedRectangle(cornerRadius: 22).fill(Color(.secondarySystemBackground)) }
                        }
                        .accessibilityIdentifier(row.live ? "liveMessage" : row.id)
                }
            case .contextCompacted:
                TranscriptSeparator {
                    HStack(spacing: 6) {
                        RegistryIcon(token: "icon:compact", size: 16)
                        Text(row.text)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("contextCompacted")
            case .compactionActivity:
                HStack(spacing: 8) {
                    RegistryIcon(token: "icon:compact", size: 16)
                    Text(row.text).modifier(ActivityShimmer(animated: row.live))
                }
                .font(.footnote).foregroundStyle(.secondary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("contextCompactionActivity")
            case .notice:
                Label(row.text, systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
            case .browserActivity:
                HStack(spacing: 6) {
                    RegistryIcon(token: "tool-cursor", size: 16).accessibilityHidden(true)
                    Text(row.text).lineLimit(1)
                }.font(.footnote).foregroundStyle(.secondary).frame(minHeight: TranscriptRowMetrics.summaryHeight)
                    .accessibilityIdentifier(row.id)
            case .media: ChatMediaGallery(session: session, media: row.media)
            case .tool: EmptyView()
            case .subagents: SubagentSummaryRow(text: row.text, open: openSubagents)
            }
            if isPreview, let id = row.deferredArtifactID, let readContent {
                Button("Read full message", systemImage: "text.alignleft") { readContent(id) }
                    .font(.subheadline.weight(.medium))
            }
            if !isMate, row.kind == .response, !row.live, let forkRunID {
                ForkConversationButton(session: session, runID: forkRunID, fork: fork)
            }
        }
        .frame(maxWidth: .infinity, alignment: row.kind == .prompt ? .trailing : .leading)
        .contextMenu {
            if !row.isCompaction {
                Button(row.live ? "Copy current text" : isPreview ? "Copy message preview" : "Copy message", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = fullText ?? row.text
                    actionToast?.show(isPreview && !row.live ? "Message preview copied" : "Message copied")
                }
            }
        }
    }
}

private struct MateTaskCard: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let link: MateAssignmentLink
    @Environment(\.openMateConversation) private var openChat
    @Environment(\.openMateAssignment) private var openAssignment
    @State private var loaded: (owner: Int, link: MateAssignmentLink, assignment: MateAssignment)?
    @State private var error: String?
    @State private var retry = 0
    private var assignment: MateAssignment? {
        guard let loaded, loaded.owner == session.ownership, loaded.link == link else { return nil }
        return loaded.assignment
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            taskSummary
            if let runID = assignment?.workerRunId, runID != link.runID {
                Button { openChat(runID) } label: {
                    HStack(spacing: 10) {
                        Text(assignment?.assignee?.isArchived == true ? "Open archived Mate chat" : "Open Mate chat")
                        Image(systemName: "arrow.right").font(.caption.weight(.semibold)).accessibilityHidden(true)
                    }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14).frame(minHeight: 44)
                    .background(Color(.secondarySystemBackground), in: .capsule)
                    .contentShape(.capsule)
                }
                .buttonStyle(ChatPressStyle())
                .accessibilityIdentifier("openMateTaskChat")
            }
        }
        .task(id: "\(session.ownership):\(link.runID):\(link.id):\(session.matesRevision):\(session.isConnected):\(retry)") {
            guard session.isConnected, session.supportsMates else { return }
            let owner = session.ownership
            do {
                let assignment = try await session.loadMateAssignment(link.id, runID: link.runID)
                guard !Task.isCancelled, owner == session.ownership else { return }
                loaded = (owner, link, assignment); error = nil
            }
            catch {
                if !Task.isCancelled, owner == session.ownership, session.viewingRunID == link.runID {
                    self.error = error.localizedDescription
                }
            }
        }
    }

    private var taskSummary: some View {
        let showDetails = assignment != nil && session.isConnected && openAssignment != nil
        return VStack(alignment: .leading, spacing: 10) {
            if showDetails, let openAssignment {
                Button { openAssignment(link) } label: {
                    cardHeader(disclosure: true)
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
                }
                .buttonStyle(ChatPressStyle())
                .accessibilityHint("Opens assignment details")
                .accessibilityIdentifier("openMateAssignment-\(link.id)")
            } else {
                cardHeader(disclosure: false)
            }
            if let assignment {
                if let result = assignment.result, !result.isEmpty { ChatMessageBody(text: result) }
                if let failure = assignment.error { Text(failure).font(.footnote).foregroundStyle(.secondary) }
            } else if error == nil && session.isConnected && session.supportsMates {
                SkeletonLine(width: 176, height: 11).accessibilityLabel("Loading assignment…")
            }
            if let error {
                Text(error).font(.footnote).foregroundStyle(.secondary)
                Button("Retry") { retry += 1 }
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mateAssignment-\(link.id)")
    }

    private func cardHeader(disclosure: Bool) -> some View {
        HStack(spacing: 10) {
            if let mate = assignment?.assignee {
                MateRobotThumbnail(preset: MateRobotAssets.catalogue?.preset(for: mate.avatar, mateID: mate.id))
                    .frame(width: 30, height: 30).saturation(mate.isArchived ? 0.25 : 1)
            } else { RegistryIcon(token: "icon:assistant-steps", tint: .primary) }
            VStack(alignment: .leading, spacing: 4) {
                if let assignment {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) {
                            taskTitle.fixedSize(horizontal: true, vertical: false)
                            MateTaskStatusBadge(status: assignment.status).fixedSize(horizontal: true, vertical: false)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            taskTitle
                            MateTaskStatusBadge(status: assignment.status)
                        }
                    }
                } else { taskTitle }
                if let mate = assignment?.assignee {
                    HStack(spacing: 8) {
                        Text(mate.name).font(.subheadline).foregroundStyle(.secondary)
                        if mate.isArchived { ArchivedMateBadge() }
                    }
                }
            }
            if disclosure {
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary).accessibilityHidden(true)
            }
        }
    }

    private var taskTitle: some View {
        let title = assignment?.title ?? "Mate request"
        return Text(title).font(.headline).foregroundStyle(.primary)
    }
}

private struct MateTaskStatusBadge: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let status: String

    private var appearance: (label: String, symbol: String, tint: Color) {
        switch status {
        case "queued": ("Queued", "clock", .blue)
        case "running": ("Running", "play.fill", .blue)
        case "blocked": ("Blocked", "exclamationmark.triangle.fill", .orange)
        case "completed": ("Completed", "checkmark", .green)
        case "failed": ("Failed", "xmark", .red)
        case "canceled": ("Canceled", "stop.fill", .secondary)
        case "uncertain": ("Delivery uncertain", "exclamationmark.triangle.fill", .orange)
        default: (status.capitalized, "circle", .secondary)
        }
    }

    var body: some View {
        let (label, symbol, tint) = appearance
        HStack(spacing: 4) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(label)
        }
        .font(.caption2.weight(.semibold))
        .foregroundStyle(tint.mix(with: .primary, by: 0.35))
        .padding(.horizontal, 7).padding(.vertical, 3)
        .background(tint.opacity(0.14), in: .capsule)
    }
}

struct ArchivedMateBadge: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "archivebox").accessibilityHidden(true)
            Text("Archived")
        }
        .font(.caption2.weight(.medium)).foregroundStyle(.secondary)
        .accessibilityIdentifier("archivedMateBadge")
    }
}

private struct TranscriptSeparator<Content: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(spacing: 8) {
            rule
            content().layoutPriority(1)
            rule
        }
        .font(.caption).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity).padding(.vertical, 5)
    }

    private var rule: some View {
        Color.clear.frame(minWidth: 8, maxWidth: .infinity).frame(height: 1)
            .overlay {
                GeometryReader { geometry in
                    Path { path in
                        path.move(to: .zero)
                        path.addLine(to: CGPoint(x: geometry.size.width, y: 0))
                    }.stroke(.tertiary, style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                }
            }
    }
}

private struct ContextHandoffNotice: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let from: PromptProvider.Endpoint
    let to: PromptProvider.Endpoint

    var body: some View {
        TranscriptSeparator {
            ViewThatFits(in: .horizontal) {
                endpoints(showModels: true, showTitle: true).fixedSize()
                endpoints(showModels: false, showTitle: true).fixedSize()
                endpoints(showModels: false, showTitle: false).fixedSize()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Context handoff from \(Provider.name(from.providerID)) \(from.label) to \(Provider.name(to.providerID)) \(to.label)")
    }

    private func endpoints(showModels: Bool, showTitle: Bool) -> some View {
        HStack(spacing: 5) {
            if showModels || !showTitle { RegistryIcon(token: "icon:handoff", size: 14) }
            if showTitle { Text("Handoff") }
            ProviderMark(id: from.providerID, size: 15)
            if showModels { Text(from.label) }
            Image(systemName: "arrow.right").font(.caption2)
            ProviderMark(id: to.providerID, size: 15)
            if showModels { Text(to.label) }
        }
    }
}

struct PromptBubble: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let text: String
    let skills: [ContextSkill]
    let fill: Color
    var isHandoffDestination = false
    @Environment(\.mateChatTint) private var mateTint
    @Environment(\.colorScheme) private var colorScheme
    static let horizontalPadding: CGFloat = 16
    static let verticalPadding: CGFloat = 12
    static let cornerRadius: CGFloat = 22

    var body: some View {
        let dark = colorScheme == .dark
        let ink = mateTint?.mix(with: dark ? .white : .black, by: dark ? 0.12 : 0.60, in: .device) ?? .primary
        let surface = mateTint?.mix(with: dark ? .black : .white, by: dark ? 0.78 : 0.84, in: .device)
            ?? fill.mix(with: dark ? Color(white: 20.0 / 255) : .white, by: dark ? 0.54 : 0.86, in: .device)
        Self.label(text: text, skills: skills, ink: ink).textSelection(.enabled)
            .background(surface, in: .rect(cornerRadius: Self.cornerRadius))
            .opacity(isHandoffDestination ? 0 : 1)
            .anchorPreference(key: PromptHandoffDestinationKey.self, value: .bounds) { bounds in
                isHandoffDestination ? PromptHandoffDestination(bounds: bounds, text: text, skills: skills, ink: ink, fill: surface) : nil
            }
            .padding(.leading, 56)
    }

    static func label(text: String, skills: [ContextSkill], ink: Color) -> some View {
        InlineContextText(text: text, skills: skills, ink: ink).font(.body).lineSpacing(3)
            .padding(.horizontal, horizontalPadding).padding(.vertical, verticalPadding)
    }
}

/// Only a composer send can launch a flight. Both transcript copies already share the pending row ID.
@MainActor @Observable
final class PromptHandoff {
    struct Launch: Identifiable {
        let id: String
        let runID: String
        let owner: Int
        let origin: CGRect
        var rowID: String { "pending:" + id }
    }

    private(set) var launch: Launch?

    func begin(origin: CGRect, pending: PendingMessage, owner: Int) {
        guard let runID = pending.runID, !pending.text.isEmpty, !pending.isQueueOwned, !pending.isSteering else { return }
        launch = Launch(id: pending.id, runID: runID, owner: owner, origin: origin)
        // The destination may never mount if the reader is covered or navigation changes.
        Task { [weak self, id = pending.id] in
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            self?.finish(id)
        }
    }

    func finish(_ id: String) {
        if launch?.id == id { launch = nil }
    }
}

private extension EnvironmentValues {
    @Entry var promptHandoffRowID: String? = nil
}

private struct PromptHandoffDestination {
    let bounds: Anchor<CGRect>
    let text: String
    let skills: [ContextSkill]
    let ink: Color
    let fill: Color
}

private struct PromptHandoffDestinationKey: PreferenceKey {
    static let defaultValue: PromptHandoffDestination? = nil
    static func reduce(value: inout PromptHandoffDestination?, nextValue: () -> PromptHandoffDestination?) {
        if let destination = nextValue() { value = destination }
    }
}

struct PromptHandoffOverlay: ViewModifier {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let launch: PromptHandoff.Launch?
    let finished: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.conversationPaneVisible) private var paneVisible

    func body(content: Content) -> some View {
        let active = paneVisible && !reduceMotion ? launch : nil
        content.environment(\.promptHandoffRowID, active?.rowID)
            .overlayPreferenceValue(PromptHandoffDestinationKey.self) { destination in
                if let active, let destination {
                    PromptHandoffFlight(launch: active, destination: destination, finished: finished)
                        .id(active.id)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
    }
}

private struct PromptHandoffFlight: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    private static let duration = 0.42
    let launch: PromptHandoff.Launch
    let destination: PromptHandoffDestination
    let finished: (String) -> Void
    @State private var start = Date()

    var body: some View {
        GeometryReader { geometry in
            let origin = geometry.frame(in: .global).origin
            let from = launch.origin.offsetBy(dx: -origin.x, dy: -origin.y)
                .insetBy(dx: -PromptBubble.horizontalPadding, dy: -PromptBubble.verticalPadding)
            // Keep the landing anchored to the row as the keyboard and transcript move.
            let to = geometry[destination.bounds]
            TimelineView(.animation) { timeline in
                let time = min(1, max(0, timeline.date.timeIntervalSince(start) / Self.duration))
                let remaining = 1 - time
                let progress = 1 - remaining * remaining * remaining
                let fill = min(1, max(0, (time - 0.28) / 0.55))
                let frame = CGRect(x: from.minX + (to.minX - from.minX) * progress,
                                   y: from.minY + (to.minY - from.minY) * progress,
                                   width: from.width + (to.width - from.width) * progress,
                                   height: from.height + (to.height - from.height) * progress)
                PromptBubble.label(text: destination.text, skills: destination.skills,
                                   ink: Color.primary.mix(with: destination.ink, by: fill, in: .device))
                    .frame(width: frame.width, height: frame.height, alignment: .topLeading)
                    .clipped()
                    .background(destination.fill.opacity(fill), in: .rect(cornerRadius: PromptBubble.cornerRadius))
                    .position(x: frame.midX, y: frame.midY)
            }
        }
        .task {
            do { try await Task.sleep(for: .seconds(Self.duration)) } catch { return }
            finished(launch.id)
        }
    }
}

struct MateQuestionBubble: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let entries: [MateQuestion]
    let providerID: String
    @Environment(\.mateChatTint) private var mateTint
    @ScaledMetric(relativeTo: .footnote) private var badgeSize = 26.0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                let selected = entry.selectedOptions
                let visible = entry.answer.isEmpty ? Array(entry.options.indices) : selected
                VStack(alignment: .leading, spacing: 10) {
                    Text(entry.text).fontWeight(.medium)
                    ForEach(visible, id: \.self) { index in
                        let option = entry.options[index]
                        HStack(alignment: .top, spacing: 10) {
                            Text(badge(at: index)).font(.footnote.weight(.semibold))
                                .frame(width: badgeSize, height: badgeSize)
                                .foregroundStyle(selected.isEmpty ? Color.secondary : mateTint == nil ? .white : .black)
                                .background(selected.isEmpty ? Color.primary.opacity(0.08) : mateTint ?? Provider.accent(providerID),
                                            in: .rect(cornerRadius: 7))
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(option.label)
                                if selected.isEmpty, let description = option.description {
                                    Text(description).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 3)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(selected.isEmpty ? [] : .isSelected)
                    }
                    if let status = entry.unanswered { Text(status).font(.footnote).foregroundStyle(.secondary) }
                }
                .padding(14)
                .frame(maxWidth: visible.isEmpty ? nil : .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
                if selected.isEmpty, !entry.answer.isEmpty {
                    PromptBubble(text: entry.answer.joined(separator: "\n"), skills: [], fill: Provider.accent(providerID))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
        }
    }

    private func badge(at index: Int) -> String {
        let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
        return letters.indices.contains(index) ? String(letters[index]) : String(index + 1)
    }
}

/// Atlas mirrors document-content.css while chat retains its reading styles.
enum MarkdownPresentation: Equatable {
    case chat, atlas
    var isAtlas: Bool { self == .atlas }
    var bodyFont: Font { isAtlas ? .system(.subheadline) : .body }
    func headingFont(_ level: Int) -> Font {
        guard isAtlas else { return level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline }
        switch level {
        case 1: return .system(.title3).weight(.bold)
        case 2: return .system(.body).weight(.semibold)
        case 3: return .system(.subheadline).weight(.semibold)
        default: return .system(.footnote).weight(.semibold)
        }
    }
}

/// Native Markdown uses an isolated, offline KaTeX surface only when it contains math.
struct ChatMessageBody: View, Equatable {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let text: String
    var presentation: MarkdownPresentation = .chat
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool { lhs.text == rhs.text && lhs.presentation == rhs.presentation }
    var body: some View {
        if let document = MathMarkdown.prepare(text) { MathMarkdownView(document: document, source: text, presentation: presentation) }
        else { nativeBody }
    }
    private var nativeBody: some View {
        VStack(alignment: .leading, spacing: presentation.isAtlas ? 8 : 16) {
            ForEach(Array(MessageBlock.parse(text).enumerated()), id: \.offset) { _, block in
                switch block {
                case .paragraph(let value): prose(value)
                case .heading(let level, let value): prose(value).font(presentation.headingFont(level)).padding(.top, presentation.isAtlas ? (level == 1 ? 16 : 8) : 0)
                case .list(let marker, let value, let depth):
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Text(marker).foregroundStyle(.secondary).frame(minWidth: 12, alignment: .trailing)
                        prose(value).frame(maxWidth: .infinity, alignment: .leading)
                    }.padding(.leading, 12 + CGFloat(depth) * 12)
                case .task(let checked, let value, let depth):
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Group {
                            if presentation.isAtlas {
                                RoundedRectangle(cornerRadius: 4).fill(checked ? Color.primary : Color(.tertiarySystemFill))
                                    .overlay { RoundedRectangle(cornerRadius: 4).strokeBorder(.primary.opacity(0.12)) }
                                    .overlay { if checked { Image(systemName: "checkmark").font(.caption2.bold()).foregroundStyle(Color(.systemBackground)) } }
                                    .frame(width: 16, height: 16)
                            } else {
                                Image(systemName: checked ? "checkmark.square" : "square").foregroundStyle(.secondary)
                            }
                        }.accessibilityLabel(checked ? "Completed" : "Not completed")
                        prose(value).frame(maxWidth: .infinity, alignment: .leading)
                    }.padding(.leading, 12 + CGFloat(depth) * 12)
                case .quote(let value):
                    HStack(spacing: 12) { Rectangle().fill(.secondary.opacity(0.3)).frame(width: presentation.isAtlas ? 4 : 3); AnyView(ChatMessageBody(text: value, presentation: presentation)).foregroundStyle(.secondary).italic(presentation.isAtlas) }
                        .fixedSize(horizontal: false, vertical: true)
                case .code(let language, let value): CodeBlock(language: language, code: value, presentation: presentation)
                case .table(let table): MarkdownTable(table: table, presentation: presentation)
                case .rule: Divider()
                }
            }
        }.font(presentation.bodyFont).tint(.blue).accessibilityElement(children: .contain)
    }
    private func prose(_ source: String) -> some View {
        let rendered = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
        let styled: AttributedString
        if presentation.isAtlas {
            var result = rendered
            for run in rendered.runs where run.inlinePresentationIntent?.contains(.code) == true {
                result[run.range].backgroundColor = Color(.tertiarySystemFill)
            }
            styled = result
        } else { styled = rendered }
        return Text(styled).lineSpacing(presentation.isAtlas ? 7 : 4).textSelection(.enabled)
    }
}

private struct MarkdownTable: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let table: MessageTable
    var presentation: MarkdownPresentation = .chat
    @ScaledMetric(relativeTo: .body) private var minimumColumnWidth: CGFloat = 86
    @ScaledMetric(relativeTo: .body) private var maximumColumnWidth: CGFloat = 260
    var body: some View {
        ViewThatFits(in: .horizontal) {
            grid
            ScrollView(.horizontal) {
                grid.fixedSize(horizontal: true, vertical: true)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: presentation.isAtlas ? 8 : 12))
        .clipShape(.rect(cornerRadius: presentation.isAtlas ? 8 : 12))
        .overlay { RoundedRectangle(cornerRadius: presentation.isAtlas ? 8 : 12).strokeBorder(.primary.opacity(0.08)) }
        .font(presentation.bodyFont)
        .accessibilityElement(children: .contain).accessibilityIdentifier("markdownTable")
    }
    private var grid: some View {
        MarkdownTableGrid(columns: table.header.count, minimumWidth: minimumColumnWidth, maximumWidth: maximumColumnWidth) {
            ForEach(0...table.rows.count, id: \.self) { row in
                ForEach(table.header.indices, id: \.self) { column in
                    cell(row == 0 ? table.header[column] : table.rows[row - 1][column], row: row, column: column)
                }
            }
        }
    }
    private func cell(_ source: String, row: Int, column: Int) -> some View {
        let header = row == 0
        let alignment: Alignment = table.alignments[column] == .center ? .top : table.alignments[column] == .trailing ? .topTrailing : .topLeading
        let value = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
        return Text(value).fontWeight(header ? .semibold : .regular).lineSpacing(4).textSelection(.enabled)
            .multilineTextAlignment(table.alignments[column] == .center ? .center : table.alignments[column] == .trailing ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, presentation.isAtlas ? 16 : 12).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity, alignment: alignment)
            .background(alignment: .center) {
                if header { Rectangle().fill(Color.primary.opacity(presentation.isAtlas ? 0.08 : 0.04)) }
            }
            .overlay(alignment: .trailing) {
                if presentation.isAtlas && column < table.header.count - 1 { Rectangle().fill(.primary.opacity(0.12)).frame(width: 0.5) }
            }
            .overlay(alignment: .bottom) {
                if row < table.rows.count { Rectangle().fill(.primary.opacity(0.12)).frame(height: 0.5) }
            }
            .accessibilityAddTraits(header ? .isHeader : [])
    }
}

/// Measure the actual styled SwiftUI cells, including header weight, inline
/// formatting and Dynamic Type, before assigning shared column/row bounds.
private struct MarkdownTableGrid: Layout {
    let columns: Int
    let minimumWidth: CGFloat
    let maximumWidth: CGFloat
    private func widths(_ subviews: Subviews, proposedWidth: CGFloat?) -> [CGFloat] {
        guard columns > 0 else { return [] }
        var natural = Array(repeating: 0.0, count: columns)
        for index in subviews.indices.prefix(columns * 41) {
            natural[index % columns] = max(natural[index % columns], Double(subviews[index].sizeThatFits(.unspecified).width))
        }
        return MessageTableSizing.columnWidths(natural, proposedWidth: proposedWidth.map { Double($0) },
            minimum: Double(minimumWidth), maximum: Double(maximumWidth)).map { CGFloat($0) }
    }
    private func heights(_ subviews: Subviews, widths: [CGFloat]) -> [CGFloat] {
        guard !widths.isEmpty else { return [] }
        let fitted = subviews.indices.map { index in
            Double(subviews[index].sizeThatFits(ProposedViewSize(width: widths[index % columns], height: nil)).height)
        }
        return MessageTableSizing.rowHeights(fitted, columns: columns).map { CGFloat($0) }
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let widths = widths(subviews, proposedWidth: proposal.width)
        return CGSize(width: widths.reduce(0, +), height: heights(subviews, widths: widths).reduce(0, +))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let widths = widths(subviews, proposedWidth: bounds.width)
        let heights = heights(subviews, widths: widths)
        guard !widths.isEmpty else { return }
        var y = bounds.minY
        for row in heights.indices {
            var x = bounds.minX
            for column in widths.indices {
                let index = row * columns + column
                guard index < subviews.count else { break }
                subviews[index].place(at: CGPoint(x: x, y: y), anchor: .topLeading,
                    proposal: ProposedViewSize(width: widths[column], height: heights[row]))
                x += widths[column]
            }
            y += heights[row]
        }
    }
}

private struct CodeBlock: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let language: String
    let code: String
    var presentation: MarkdownPresentation = .chat
    @Environment(ActionToast.self) private var actionToast: ActionToast?
    private var title: String {
        guard !language.isEmpty else { return "Code" }
        return language.replacingOccurrences(of: "\\", with: "/").split(separator: "/").last.map(String.init) ?? language
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(title).font(.caption.monospaced()).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .accessibilityLabel(language.isEmpty ? "Code" : language)
                Spacer()
                Button("Copy code", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = code
                    actionToast?.show("Code copied")
                }
                .labelStyle(.iconOnly).font(.caption).frame(width: 44, height: 44)
            }.padding(.leading, 14).padding(.trailing, 6)
            ScrollView(.horizontal) {
                Text(code).font(.system(presentation.isAtlas ? .footnote : .callout, design: .monospaced)).lineSpacing(4).textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false).padding(.horizontal, 14).padding(.bottom, 14)
            }
        }
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: presentation.isAtlas ? 12 : 14))
        .overlay { RoundedRectangle(cornerRadius: presentation.isAtlas ? 12 : 14).strokeBorder(.primary.opacity(0.05)) }
    }
}

struct ChatActivity: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: String
    let symbol: String
    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: symbol)
            Text(title)
        }.font(.footnote).foregroundStyle(.secondary).accessibilityElement(children: .combine)
    }
}

struct ChatNotice<Actions: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: String
    let message: String
    let symbol: String
    let warning: Bool
    var horizontalInset: CGFloat = MessageComposer.horizontalInset
    @ViewBuilder var actions: () -> Actions
    @Environment(\.solidChatNotices) private var solidChatNotices

    var body: some View {
        Group {
            if solidChatNotices {
                noticeContent.background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
            } else {
                noticeContent.modifier(GlassSurface(radius: 20, interactive: false))
            }
        }
        .accessibilityElement(children: .contain)
        .padding(.horizontal, horizontalInset)
    }

    private var noticeContent: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(warning ? Color.orange : Color(.secondaryLabel))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(message).font(.footnote).foregroundStyle(Color(.secondaryLabel))
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 16) { actions() }.font(.footnote.weight(.semibold)).buttonStyle(.plain)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
    }
}

import Foundation
import os

public struct PromptProvider: Equatable, Sendable {
    public struct Endpoint: Equatable, Sendable {
        public let providerID: String
        public let model: String?

        // Keep the recorded version even when a catalogue alias has since changed.
        public var label: String {
            guard var name = model?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else {
                return Provider.name(providerID)
            }
            if providerID == "opencode", let parts = OpenCodeModelDisplay.parts(name) { return parts.name }
            if name.lowercased().hasPrefix("claude-") {
                name = name.replacingOccurrences(of: #"-\d{8}$"#, with: "", options: .regularExpression)
                    .replacingOccurrences(of: #"(\d)-(\d)"#, with: "$1.$2", options: .regularExpression)
            }
            if ["gpt-", "claude-", "gemini-", "composer-"].contains(where: name.lowercased().hasPrefix) {
                name = name.replacingOccurrences(of: "-", with: " ").capitalized
            }
            return name.replacingOccurrences(of: #"^(GPT|Claude)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
        }
    }
    public let current: Endpoint
    public let handoffFrom: Endpoint?
}

public struct TranscriptRow: Identifiable, Equatable, Sendable {
    public var plan: PlanProposal? { tool.flatMap(PlanProposal.init) }
    public enum Kind: String, Sendable {
        case prompt, response, tool, notice, media, subagents, browserActivity, contextCompacted, compactionActivity
    }
    public var isCompaction: Bool { kind == .contextCompacted || kind == .compactionActivity }
    var isSectionBoundary: Bool { kind == .prompt || isCompaction }
    public let id: String
    public let kind: Kind
    public let text: String
    public let date: Date
    public var live: Bool
    public let deferredArtifactID: Int?
    public var tool: ToolCall? = nil
    public var media: [TranscriptMedia] = []
    public var turnID: Int? = nil
    public var promptProvider: PromptProvider? = nil
    public var contextSkills: [ContextSkill] = []
    public var delivery: PendingMessage.Status? = nil
    public var pendingAttachments: [PromptAttachment] = []
    public var subagents: [SessionSubagent] = []
    public var voiceTask: VoiceTaskLink? = nil
    public var mateTask: MateAssignmentLink? = nil
    public var voice = false
    var mateQuestions: [MateQuestion] = []
    var mateSetupTurns: [MateWelcome.Turn] = []
    /// Display-only lifecycle adjustment; the history/cache keeps the wire status.
    public var toolDisplayStatus: String? = nil
    public var toolProgress: String? = nil
    public var toolPresentation: ToolPresentation? { tool.map { ToolPresentation($0, status: toolDisplayStatus) } }
    var sourceID: Int? = nil
}

/// One bounded backend page plus ephemeral previews. Acknowledgements outlive page replacement.
public struct Transcript: Sendable {
    public struct Display: Sendable {
        public let rows: [TranscriptRow]
        public let sections: [TranscriptSection]
        public static let empty = Display(rows: [], sections: [])
    }

    // A page and its saved prompt/stream identities only change in replace().
    // Value copies may share that page's projections, never their live overlays.
    private struct Mode: Hashable, Sendable {
        let forMate: Bool
        let providerID: String?
        let previousProviderID: String?
        let activeCompactionID: Int?
        var codex: Bool? { providerID.map { $0 == "codex" } }
    }
    private struct StoredDisplay: Sendable {
        let rows: [TranscriptRow]
        let sections: [TranscriptSection]
        let tools: [Int]
    }
    /// A completion replaces the start at its original position. A repeated
    /// start cannot reopen a finished item, even after a history refresh.
    private struct Compactions: Sendable {
        struct Item: Sendable {
            let rowID: String
            var completed: Bool
        }
        var items: [Int: Item] = [:]
        var pendingID: Int?

        init(_ artifacts: [Artifact]) {
            var first: [String: Int] = [:]
            for artifact in artifacts where artifact.kind == "log" || artifact.kind == "user-prompt" {
                let meta = artifact.metadata ?? .null
                guard AgentActivity.foreground(meta) else { continue }
                if artifact.kind == "user-prompt" || meta["level"].string == "sdk-user" {
                    pendingID = nil
                    continue
                }
                guard meta["source"].string == "context_compaction" else { continue }
                let id = meta["itemId"].string.map { "compaction:" + $0 } ?? "artifact:\(artifact.id)"
                // Earlier hosts sent only the completed log, without a phase.
                let completed = meta["phase"].string != "start"
                if let original = first[id] {
                    if completed {
                        items[original]?.completed = true
                        if pendingID == original { pendingID = nil }
                    }
                    continue
                }
                first[id] = artifact.id
                items[artifact.id] = Item(rowID: id, completed: completed)
                pendingID = completed ? nil : artifact.id
            }
        }
    }

    private struct PageProjection: Sendable {
        let displays = OSAllocatedUnfairLock(initialState: [Mode: StoredDisplay]())
        let subagents: SubagentProjection
        let compactions: Compactions
        let hasLiveTools: Bool
        let hasMentions: Bool
        let promptDate: Date?
        let turnID: Int?
        let storedThought: AgentActivity?

        init(_ page: HistoryPage? = nil) {
            let calls = page?.toolCalls ?? []
            subagents = SubagentProjection(calls: calls)
            hasLiveTools = calls.contains { ["queued", "running"].contains($0.statusForDisplay()) }
            let artifacts = page?.artifacts ?? []
            compactions = Compactions(artifacts)
            hasMentions = artifacts.contains { $0.metadata?["assistantMentions"].array.isEmpty == false }
            let prompt = artifacts.last { $0.kind == "user-prompt" && AgentActivity.foreground($0.metadata ?? .null) }
            promptDate = prompt?.createdAt
            turnID = prompt.flatMap { Transcript.turnID($0.metadata ?? .null) } ?? page?.turns.last?.id
            storedThought = Self.lastThought(in: artifacts, promptDate: promptDate, turnID: turnID)
        }

        func current(_ date: Date, _ candidateTurn: Int?) -> Bool {
            if let turnID, let candidateTurn { return candidateTurn == turnID }
            return promptDate.map { date >= $0 } ?? true
        }

        private static func lastThought(in artifacts: [Artifact], promptDate: Date?, turnID: Int?) -> AgentActivity? {
            for artifact in artifacts.reversed() {
                let metadata = artifact.metadata ?? .null
                guard AgentActivity.foreground(metadata) else { continue }
                if artifact.kind == "user-prompt" { break }
                if let turnID, let candidate = Transcript.turnID(metadata) {
                    guard turnID == candidate else { continue }
                } else if let promptDate, artifact.createdAt < promptDate { continue }
                let text = artifact.content ?? ""
                if AgentActivity.thinking(kind: artifact.kind, metadata: metadata), !text.isEmpty { return AgentActivity(thinking: text) }
                if artifact.kind == "log", let prefix = ["[thinking] ", "[reasoning] "].first(where: text.hasPrefix) {
                    return AgentActivity(thinking: String(text.dropFirst(prefix.count)))
                }
            }
            return nil
        }
    }
    private var projection = PageProjection()
    public private(set) var page: HistoryPage?
    private var streams: [String: TranscriptRow] = [:]
    private var childStreams: [String: SubagentMessagePreview] = [:]
    private var mcpProgress: [String: (streamID: String, text: String)] = [:]
    private var acknowledged: Set<String> = []
    private var settled: Set<String> = []
    private var following = true
    private var frozenEnd: HistoryCursor?
    private struct PromptIdentity: Equatable, Sendable { let id: String; let date: Date }
    private var promptIdentities: [Int: PromptIdentity] = [:]
    private var streamDates: [String: Date] = [:]
    private var speechConnections: [String: String] = [:]
    private struct Thought: Sendable {
        let text: String
        let date: Date
        let turnID: Int?
        let sequence: Int
    }
    private var thoughts: [String: Thought] = [:]
    private var thoughtSequence = 0
    private var suppressStoredThoughts = false
    public init() {}
    public var isFollowing: Bool { following }
    public private(set) var isHistorical = false

    public mutating func replace(_ page: HistoryPage, direction: String = "refresh", pending: PendingMessage? = nil) {
        let previousPrompt = self.page?.artifacts.last { $0.kind == "user-prompt" }?.id
        if self.page == nil { isHistorical = page.hasNewer }
        self.page = page
        let artifactIDs = Set(page.artifacts.map(\.id))
        promptIdentities = promptIdentities.filter { artifactIDs.contains($0.key) }
        if let pending, !pending.isSteering, !pending.isQueueOwned, let artifact = page.artifacts.first(where: pending.matches) {
            // Mate requests are saved after their prompt and can share its server timestamp.
            // Keep the optimistic row ID and use server order once the prompt is saved.
            let date = pending.contextSkills.contains { $0.mateID != nil } ? artifact.createdAt : pending.date
            promptIdentities[artifact.id] = PromptIdentity(id: "pending:" + pending.id, date: date)
        }
        if previousPrompt != page.artifacts.last(where: { $0.kind == "user-prompt" })?.id { suppressStoredThoughts = false }
        if direction == "latest" { following = true; frozenEnd = nil; isHistorical = false }
        else if direction == "older" || direction == "newer" { isHistorical = page.end != nil }
        if direction == "older" || direction == "newer" || page.hasNewer {
            following = false
            frozenEnd = page.end ?? page.last?.exclusiveEnd
        } else if !following { frozenEnd = page.end ?? frozenEnd ?? page.last?.exclusiveEnd }
        for artifact in page.artifacts {
            if let id = artifact.metadata?["streamId"].string {
                acknowledged.insert(id)
                if let preview = streams[id] { streamDates[id] = preview.date }
                if let preview = childStreams[id] { streamDates[id] = preview.row.date }
                streams.removeValue(forKey: id)
                speechConnections.removeValue(forKey: id)
                childStreams.removeValue(forKey: id)
                thoughts.removeValue(forKey: id)
            }
        }
        let retainedStreams = Set(page.artifacts.compactMap { $0.metadata?["streamId"].string })
        streamDates = streamDates.filter { retainedStreams.contains($0.key) }
        projection = PageProjection(page)
    }

    public mutating func receive(_ payload: JSONValue) {
        let event = payload["event"], metadata = event["metadata"]
        guard event["type"].string == "artifact", let id = event["streamId"].string,
              !acknowledged.contains(id), !settled.contains(id) else { return }
        if event["kind"].string == "tool_progress", metadata["source"].string == "codex_mcp_progress" {
            guard let callID = metadata["toolCallId"].string, !callID.isEmpty, let text = event["content"].string else { return }
            if text.isEmpty {
                if mcpProgress[callID]?.streamID == id { mcpProgress.removeValue(forKey: callID) }
                settled.insert(id)
            } else if mcpProgress[callID] != nil || mcpProgress.count < 64 {
                mcpProgress[callID] = (id, String(text.prefix(201)))
            }
            return
        }
        if metadata["voice"].bool {
            guard ["user-prompt", "report"].contains(event["kind"].string ?? ""),
                  let connectionID = metadata["realtimeSessionId"].string,
                  let text = event["content"].string, !text.isEmpty else { return }
            let kind: TranscriptRow.Kind = event["kind"].string == "user-prompt" ? .prompt : .response
            streams[id] = TranscriptRow(id: "stream:" + id, kind: kind, text: String(text.prefix(16_384)),
                date: streams[id]?.date ?? Date(timeIntervalSince1970: (metadata["voiceStartedAt"].number ?? payload["ts"].number ?? 0) / 1000),
                live: metadata["streaming"] != .bool(false), deferredArtifactID: nil, turnID: Self.turnID(metadata), voice: true)
            speechConnections[id] = connectionID
            if streams[id]?.live == false { settled.insert(id) }
            if speechConnections.count > 50, let oldest = speechConnections.keys.min(by: { (streams[$0]?.date ?? .distantPast) < (streams[$1]?.date ?? .distantPast) }) {
                speechConnections.removeValue(forKey: oldest); streams.removeValue(forKey: oldest)
            }
            return
        }
        if !AgentActivity.foreground(metadata) {
            guard ["report", "result", "command_result"].contains(event["kind"].string ?? ""),
                  !AgentActivity.thinking(kind: event["kind"].string ?? "", metadata: metadata),
                  let parent = metadata["parentToolUseId"].string ?? metadata["parentToolCallId"].string ?? metadata["agentId"].string,
                  let text = event["content"].string, !text.isEmpty else { return }
            let row = TranscriptRow(id: "stream:" + id, kind: .response, text: text,
                date: childStreams[id]?.row.date ?? Date(timeIntervalSince1970: (payload["ts"].number ?? 0) / 1000),
                live: metadata["streaming"] != .bool(false), deferredArtifactID: nil)
            childStreams[id] = SubagentMessagePreview(streamID: id, parentID: parent, row: row)
            if !row.live { settled.insert(id) }
            if childStreams.count > 4, let oldest = childStreams.filter({ $0.key != id }).min(by: { $0.value.row.date < $1.value.row.date })?.key {
                childStreams.removeValue(forKey: oldest)
            }
            return
        }
        if AgentActivity.thinking(kind: event["kind"].string ?? "", metadata: metadata) {
            let text = String((event["content"].string ?? "").suffix(4096))
            guard !AgentActivity.preview(text).isEmpty, metadata["streaming"] != .bool(false) else {
                thoughts.removeValue(forKey: id); settled.insert(id); return
            }
            thoughtSequence += 1
            thoughts[id] = Thought(text: text, date: Date(timeIntervalSince1970: (payload["ts"].number ?? 0) / 1000),
                                   turnID: Self.turnID(metadata), sequence: thoughtSequence)
            if thoughts.count > 4, let oldest = thoughts.min(by: { $0.value.sequence < $1.value.sequence })?.key { thoughts.removeValue(forKey: oldest) }
            return
        }
        guard event["kind"].string == "report", ["agent_message_streaming", "assistant.message_delta"].contains(metadata["source"].string ?? "") else { return }
        guard !voiceNarration(metadata) else { return }
        guard let text = event["content"].string, !text.isEmpty else { streams.removeValue(forKey: id); return }
        // The standalone Codex commentary becomes a title once its history row arrives.
        if id.hasPrefix("codex-msg-"), metadata["source"].string == "agent_message_streaming", Self.isBrowserActivityPreview(text) {
            streams.removeValue(forKey: id)
            return
        }
        clearThoughts(); suppressStoredThoughts = true
        streams[id] = TranscriptRow(id: "stream:" + id, kind: .response, text: text,
                                    date: streams[id]?.date ?? Date(timeIntervalSince1970: (payload["ts"].number ?? 0) / 1000),
                                    live: true, deferredArtifactID: nil, turnID: Self.turnID(metadata))
        if metadata["streaming"] == .bool(false) { settle(id) }
    }

    private mutating func settle(_ id: String) {
        settled.insert(id)
        if let row = streams[id] {
            streams[id] = TranscriptRow(id: row.id, kind: row.kind, text: row.text, date: row.date, live: false, deferredArtifactID: nil, turnID: row.turnID)
        }
    }
    public mutating func settleTurn() {
        for id in Array(streams.keys) where speechConnections[id] == nil { settle(id) }
        for id in Array(childStreams.keys) {
            if let preview = childStreams[id] {
                let row = preview.row
                childStreams[id]?.row = TranscriptRow(id: row.id, kind: row.kind, text: row.text, date: row.date, live: false, deferredArtifactID: nil)
                settled.insert(id)
            }
        }
        clearToolProgress(); clearThoughts(); suppressStoredThoughts = true
    }
    private mutating func clearToolProgress() {
        settled.formUnion(mcpProgress.values.map { $0.streamID })
        mcpProgress.removeAll()
    }
    private mutating func clearThoughts() { settled.formUnion(thoughts.keys); thoughts.removeAll() }
    public mutating func clearStreams() {
        streams.removeAll(); speechConnections.removeAll(); childStreams.removeAll()
        clearToolProgress(); clearThoughts(); suppressStoredThoughts = true
    }
    public mutating func closeVoice(_ connectionID: String) {
        for (id, owner) in speechConnections where owner == connectionID && streams[id]?.live == true {
            streams.removeValue(forKey: id); speechConnections.removeValue(forKey: id); settled.insert(id)
        }
    }

    public var subagents: [SessionSubagent] { projection.subagents.agents }
    public var hasPendingCompaction: Bool { !isHistorical && projection.compactions.pendingID != nil }
    public var hasMateMentions: Bool { projection.hasMentions }
    public func subagentFlow(for agent: SessionSubagent) -> SubagentFlow? {
        guard let page else { return nil }
        return SubagentProjection.flow(for: agent, page: page, previews: isHistorical ? [] : Array(childStreams.values),
                                       dates: streamDates, progress: isHistorical ? [:] : mcpProgress.mapValues { $0.text })
    }

    private func progress(for row: TranscriptRow) -> String? {
        guard let tool = row.tool, tool.status == "running", let id = tool.toolId else { return nil }
        return mcpProgress[id]?.text
    }

    private var activeTool: ToolCall? {
        // Activity always considers the full foreground, even for Mate views.
        guard projection.hasLiveTools else { return nil }
        let base = storedDisplay(forMate: false, providerID: nil)
        let latest = streams.values.max(by: Self.ordered)
        for index in base.tools.reversed() {
            let row = base.rows[index]
            guard projection.current(row.date, row.turnID) else { continue }
            if progress(for: row) == nil && (!row.live || Self.retired(row, before: latest)?.live == false) { continue }
            return row.tool
        }
        return nil
    }

    var isStreamingReply: Bool {
        guard !isHistorical, !streams.isEmpty else { return false }
        return streams.values.contains { $0.live && !$0.voice && projection.current($0.date, $0.turnID) } && activeTool == nil
    }

    public var activity: AgentActivity? {
        guard !isHistorical else { return nil }
        if let activeTool { return AgentActivity(tool: activeTool) }
        if streams.values.contains(where: { $0.live && projection.current($0.date, $0.turnID) }) { return nil }
        if let thought = thoughts.values.filter({ projection.current($0.date, $0.turnID) }).max(by: { $0.sequence < $1.sequence }) {
            return AgentActivity(thinking: thought.text)
        }
        if !suppressStoredThoughts, let thought = projection.storedThought { return thought }
        return AgentActivity()
    }

    public mutating func setFollowing(_ value: Bool) {
        following = value && page?.hasNewer != true
        if following { frozenEnd = nil; isHistorical = false }
        else if frozenEnd == nil { frozenEnd = page?.end ?? page?.last?.exclusiveEnd }
    }

    public func rowID(for artifact: Artifact) -> String {
        if let item = projection.compactions.items[artifact.id] { return item.rowID }
        return promptIdentities[artifact.id]?.id ?? artifact.metadata?["streamId"].string.map { "stream:" + $0 } ?? "artifact:\(artifact.id)"
    }

    private func storedDisplay(forMate: Bool, providerID: String?, previousProviderIDs: [String]? = nil,
                               runActive: Bool = false) -> StoredDisplay {
        let mode = Mode(forMate: forMate, providerID: providerID,
                        previousProviderID: previousProviderIDs?.count == 1 ? previousProviderIDs?.first : nil,
                        activeCompactionID: runActive && !forMate && !isHistorical ? projection.compactions.pendingID : nil)
        return projection.displays.withLock { displays in
            if let cached = displays[mode] { return cached }
            let rows = storedRows(for: mode)
            let tools = rows.indices.filter { index in
                guard let tool = rows[index].tool else { return false }
                return rows[index].live || tool.status == "running" || tool.status == "queued"
            }
            let display = StoredDisplay(rows: rows, sections: TranscriptSection.build(rows, foldsResponses: !forMate), tools: tools)
            displays[mode] = display
            return display
        }
    }

    /// Match desktop's prompt-to-turn ordering once per stored page. A steer
    /// shares its turn, and the newest turn may be disjoint from the page.
    private func promptProviders(for mode: Mode) -> [Int: PromptProvider] {
        guard let page, !mode.forMate, let current = mode.providerID,
              page.turns.contains(where: { $0.metadata?["priorSession"].bool == true || $0.metadata?["handoffProviderId"].string != nil })
        else { return [:] }
        let turns = page.turns.sorted { ($0.turnIndex ?? $0.id) < ($1.turnIndex ?? $1.id) }
        var indexes: [Int: Int] = [:]
        for (index, turn) in turns.enumerated() { indexes[turn.id] = index }
        func endpoint(_ turn: RunTurn) -> PromptProvider.Endpoint? {
            // Older hosts only mark priorSession. Use a single known previous provider, never guess from a model.
            let fallback = turn.metadata?["priorSession"].bool == true ? mode.previousProviderID : current
            guard let id = turn.metadata?["handoffProviderId"].string ?? fallback else { return nil }
            return .init(providerID: id, model: turn.model)
        }
        var result: [Int: PromptProvider] = [:], index = -1
        for prompt in page.artifacts where prompt.kind == "user-prompt" {
            let metadata = prompt.metadata ?? .null
            guard !metadata["forkHistory"].bool else { continue }
            let starts = metadata["delivery"].string != "steer"
            if let id = Self.turnID(metadata) {
                guard let matched = indexes[id] else { continue }
                index = matched
            } else if starts || index < 0 { index += 1 }
            guard turns.indices.contains(index), let to = endpoint(turns[index]) else { continue }
            var from: PromptProvider.Endpoint?
            if starts, index > 0, let previous = turns[index - 1].turnIndex, let next = turns[index].turnIndex,
               previous < next, previous + 1 == next, let source = endpoint(turns[index - 1]), source.providerID != to.providerID {
                from = source
            }
            result[prompt.id] = .init(current: to, handoffFrom: from)
        }
        return result
    }

    private func storedRows(for mode: Mode) -> [TranscriptRow] {
        let forMate = mode.forMate
        let artifacts = page?.artifacts ?? []
        let asyncHistory = forMate ? MateQuestion.asyncHistory(artifacts) : (questions: [:], representedReplies: [])
        let providers = promptProviders(for: mode)
        let hiddenImageCopies = TranscriptMedia.hiddenGeneratedImageCopies(in: artifacts)
        var rows = artifacts.compactMap { artifact -> TranscriptRow? in
            let metadata = artifact.metadata ?? .null
            guard (metadata["voice"].bool || AgentActivity.foreground(metadata)), !AgentActivity.thinking(kind: artifact.kind, metadata: metadata),
                  artifact.kind != "prompt_suggestion", !hiddenImageCopies.contains(artifact.id),
                  !asyncHistory.representedReplies.contains(artifact.id) else { return nil }
            if forMate && !metadata["outputSelected"].bool && (metadata["working"].bool || metadata["viewed"].bool) { return nil }
            if artifact.kind == "report", voiceNarration(metadata) { return nil }
            var text = artifact.content ?? ""
            let kind: TranscriptRow.Kind
            var media: [TranscriptMedia] = []
            var mateTask: MateAssignmentLink?
            let taskInput = metadata["assistantTaskInput"]
            let isTaskInput = artifact.kind == "user-prompt" && taskInput["messageId"].string != nil
                && taskInput["assignmentId"].string != nil
            switch artifact.kind {
            case "user-prompt":
                if isTaskInput {
                    guard taskInput["kind"].string == "request", let id = taskInput["assignmentId"].string else { return nil }
                    kind = .response
                    mateTask = MateAssignmentLink(id: id, runID: artifact.runId)
                    text = "Mate request"
                } else { kind = .prompt }
                media = TranscriptMedia.prompt(metadata, runID: artifact.runId)
            case "report", "result", "command_result":
                let codex = mode.codex ?? (metadata["streamId"].string?.hasPrefix("codex-msg-") == true)
                let source = metadata["source"].string
                if artifact.kind == "report", codex, source == "agent_message_streaming", Self.isBrowserActivityPreview(text) { return nil }
                if artifact.kind == "report", codex, source == "agent_message", metadata["messagePhase"].string == "commentary",
                   let title = Self.browserActivityTitle(text) {
                    kind = .browserActivity
                    text = title
                } else {
                    kind = .response
                    if source == "assistant_assignment", let id = metadata["assignmentId"].string {
                        mateTask = MateAssignmentLink(id: id, runID: artifact.runId)
                        text = "Mate request"
                    }
                }
            case "log":
                if metadata["source"].string == "context_compaction" {
                    guard !forMate, let item = self.projection.compactions.items[artifact.id] else { return nil }
                    let active = mode.activeCompactionID == artifact.id
                    return TranscriptRow(id: item.rowID, kind: item.completed ? .contextCompacted : .compactionActivity,
                                         text: item.completed ? "Context compacted" : active ? "Compacting context…" : "Context compaction interrupted",
                                         date: artifact.createdAt, live: active, deferredArtifactID: nil,
                                         turnID: Self.turnID(metadata), sourceID: artifact.id)
                }
                guard metadata["level"].string == "error" || forMate && metadata["level"].string == "warn" else { return nil }
                kind = .notice
            case "file", "document", "image", "visualization":
                guard let item = TranscriptMedia.artifact(artifact) else { return nil }
                kind = .media; media = [item]; text = ""
            default: return nil
            }
            let questions = asyncHistory.questions[artifact.id] ?? []
            let setup = metadata["question"]["profileSetup"]
            let setupTurns = forMate && metadata["source"].string == "assistant_welcome" && setup["saved"].bool
                ? Array(((try? setup["turns"].decode([MateWelcome.Turn].self)) ?? []).prefix(2)) : []
            guard !text.isEmpty || !media.isEmpty || !questions.isEmpty || !setupTurns.isEmpty else { return nil }
            let streamID = metadata["streamId"].string
            let identity = promptIdentities[artifact.id]
            let id = rowID(for: artifact)
            let date = identity?.date ?? streamID.flatMap { streamDates[$0] } ?? metadata["voiceStartedAt"].number.map { Date(timeIntervalSince1970: $0 / 1000) } ?? artifact.createdAt
            let mates = metadata["assistantMentions"].array.compactMap { mention -> ContextSkill? in
                guard let id = mention["id"].string, let name = mention["name"].string,
                      mention["token"].string == "@assistant-" + id else { return nil }
                return .mate(id: id, name: name)
            }
            let files = kind == .prompt ? metadata["files"].array.compactMap { WorkspaceFileMatch.read($0, history: true) }.map(ContextSkill.workspaceFile) : []
            let skills = metadata["skills"]
            let context = skills.array.isEmpty ? [] : ((try? skills.decode([ContextSkill].self)) ?? [])
            return TranscriptRow(id: id, kind: kind, text: text, date: date, live: false,
                                 deferredArtifactID: mateTask == nil && questions.isEmpty && (metadata["mobileContentDeferred"].bool || metadata["mobileContentDeferred"]["chars"].number != nil) ? artifact.id : nil, media: media,
                                 turnID: Self.turnID(metadata), promptProvider: providers[artifact.id], contextSkills: mates + files + context,
                                 delivery: identity == nil ? nil : .accepted,
                                 voiceTask: VoiceTaskLink.read(metadata["voiceTask"]), mateTask: mateTask, voice: metadata["voice"].bool,
                                 mateQuestions: questions, mateSetupTurns: setupTurns, sourceID: artifact.id)
        }
        let projection = self.projection.subagents
        rows += (page?.toolCalls ?? []).filter {
            $0.parentToolCallId == nil && AgentActivity.foreground($0.metadata ?? .null) && !projection.rootCallIDs.contains($0.id)
        }.map {
            TranscriptRow(id: "tool:\($0.id)", kind: .tool, text: "\($0.toolName) · \($0.status)", date: $0.createdAt,
                          live: ["queued", "running"].contains($0.statusForDisplay()), deferredArtifactID: nil, tool: $0, turnID: Self.turnID($0.metadata ?? .null), sourceID: $0.id)
        }
        if let first = projection.firstCall, !projection.agents.isEmpty {
            rows.append(TranscriptRow(id: "subagents:\(first.id)", kind: .subagents,
                text: "Spawned \(projection.agents.count) \(projection.agents.count == 1 ? "agent" : "agents")", date: first.createdAt,
                live: false, deferredArtifactID: nil, turnID: Self.turnID(first.metadata ?? .null), subagents: projection.agents))
        }
        rows.sort(by: Self.ordered)
        // Later foreground output retires prior unfinished previews, except for
        // background MCP tasks whose explicit lifecycle still controls display.
        if let latest = rows.last(where: { $0.kind != .subagents && !$0.isCompaction && !Self.inflight($0) }) {
            for index in rows.indices {
                if let updated = Self.retired(rows[index], before: latest) { rows[index] = updated }
            }
        }
        // Match the desktop Mate transcript while leaving the full page available to approvals and history.
        guard forMate else { return rows }
        return rows.filter { row in
            if row.kind == .subagents || row.kind == .browserActivity { return false }
            guard let tool = row.tool else { return true }
            return tool.isMateQuestion || (tool.metadata?["mcpApp"] ?? .null) != .null
        }
    }

    private static func ordered(_ lhs: TranscriptRow, _ rhs: TranscriptRow) -> Bool {
        // The phone can timestamp the first prompt before the server writes the welcome.
        if lhs.mateSetupTurns.isEmpty != rhs.mateSetupTurns.isEmpty { return !lhs.mateSetupTurns.isEmpty }
        if lhs.date != rhs.date { return lhs.date < rhs.date }
        // Desktop orders artifacts before tools on timestamp ties, then by the
        // numeric database id ("tool:10" must never sort before "tool:9").
        if (lhs.kind == .tool) != (rhs.kind == .tool) { return rhs.kind == .tool }
        let left = lhs.sourceID ?? 0, right = rhs.sourceID ?? 0
        if left != right { return left < right }
        return lhs.id < rhs.id
    }

    private static func inflight(_ row: TranscriptRow) -> Bool {
        row.toolDisplayStatus == nil && (row.tool?.status == "running" || row.tool?.status == "queued")
    }

    private static func retired(_ row: TranscriptRow, before output: TranscriptRow?) -> TranscriptRow? {
        guard let output, inflight(row), let call = row.tool, ordered(row, output) else { return nil }
        var updated = row
        updated.toolDisplayStatus = "done"
        updated.live = ["running", "queued"].contains(call.statusForDisplay(overriding: "done"))
        return updated
    }

    private func mergedRows(_ base: StoredDisplay, pending: PendingMessage?, runID: String) -> (rows: [TranscriptRow], unchanged: Int) {
        var rows = base.rows, unchanged = rows.count
        guard !isHistorical else { return (rows, unchanged) }
        let latest = streams.values.max(by: Self.ordered)
        if latest != nil || !mcpProgress.isEmpty {
            for index in base.tools {
                if let text = progress(for: rows[index]) {
                    // A parallel call can still be active after a sibling produces output.
                    rows[index].toolDisplayStatus = nil
                    rows[index].toolProgress = text
                    rows[index].live = true
                    unchanged = min(unchanged, index)
                } else if let updated = Self.retired(rows[index], before: latest) {
                    rows[index] = updated
                    unchanged = min(unchanged, index)
                }
            }
        }
        // Live rows usually append. An older preview or a voice prompt may
        // instead split a saved turn, including at a timestamp tie.
        func insert(_ row: TranscriptRow) {
            let index = rows.lastIndex(where: { !Self.ordered(row, $0) }).map { $0 + 1 } ?? 0
            rows.insert(row, at: index)
            unchanged = min(unchanged, index)
        }
        for row in streams.values { insert(row) }
        // Optimistic input does not count as output that completes a tool.
        if let pending, !pending.isSteering, !pending.isQueueOwned, pending.runID == runID,
           page?.artifacts.contains(where: pending.matches) != true {
            insert(TranscriptRow(id: "pending:" + pending.id, kind: .prompt, text: pending.text, date: pending.date,
                                 live: false, deferredArtifactID: nil, contextSkills: pending.contextSkills,
                                 delivery: pending.status, pendingAttachments: pending.attachments))
        }
        return (rows, unchanged)
    }

    public var rows: [TranscriptRow] { rows(pending: nil, runID: "") }

    public func rows(pending: PendingMessage?, runID: String, forMate: Bool = false, providerID: String? = nil) -> [TranscriptRow] {
        let base = storedDisplay(forMate: forMate, providerID: providerID)
        return mergedRows(base, pending: pending, runID: runID).rows
    }

    public func display(pending: PendingMessage?, runID: String, forMate: Bool = false, providerID: String? = nil,
                        previousProviderIDs: [String]? = nil, runActive: Bool = false) -> Display {
        let base = storedDisplay(forMate: forMate, providerID: providerID, previousProviderIDs: previousProviderIDs, runActive: runActive)
        let (rows, unchanged) = mergedRows(base, pending: pending, runID: runID)
        guard unchanged < rows.count else { return Display(rows: rows, sections: base.sections) }

        // Prompts and compactions stand alone. A reply can join the preceding section
        // and change which earlier messages fold, so rebuild from that boundary.
        var sections: [TranscriptSection] = []
        var start = 0
        for section in base.sections {
            let end = start + section.rows.count
            guard end <= unchanged else { break }
            if end == unchanged && section.rows.first?.isSectionBoundary != true && !rows[end].isSectionBoundary { break }
            sections.append(section)
            start = end
        }
        sections += TranscriptSection.build(Array(rows[start...]), foldsResponses: !forMate)
        return Display(rows: rows, sections: sections)
    }

    private static let browserActivityPrefix = #"::browser-complete{title=""#

    private static func isBrowserActivityPreview(_ text: String) -> Bool {
        let candidate = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !candidate.contains(where: \.isNewline) && (candidate.hasPrefix(browserActivityPrefix) ||
            (candidate.hasPrefix("::") && browserActivityPrefix.hasPrefix(candidate)))
    }

    private static func browserActivityTitle(_ text: String) -> String? {
        guard text.hasPrefix(browserActivityPrefix),
              let match = text.wholeMatch(of: #/^::browser-complete\{title="((?:[^"\\\r\n]|\\["\\])+)"\}\s*/#) else { return nil }
        let title = match.1.replacingOccurrences(of: #"\\(["\\])"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return title.isEmpty ? nil : title
    }

    private static func turnID(_ metadata: JSONValue) -> Int? {
        guard let number = metadata["turnId"].number, number > 0, number < Double(Int.max), number.rounded() == number else { return nil }
        return Int(number)
    }

    private func voiceNarration(_ metadata: JSONValue) -> Bool {
        if metadata["voice"].bool || metadata["inputSource"].string == "text" { return false }
        if metadata["inputSource"].string == "voice" { return true }
        guard let nativeID = metadata["providerTurnId"].string else { return false }
        if let turn = page?.turns.first(where: { $0.metadata?["providerTurnId"].string == nativeID }) {
            return turn.metadata?["inputSource"].string == "voice"
        }
        return metadata["realtimeSessionId"].string != nil
    }

    public func request(runID: String, direction: String) throws -> JSONValue {
        var body: [String: JSONValue] = ["runId": .string(runID), "profile": .string("mobile"), "conversationWindow": .bool(true), "direction": .string(direction), "deferToolOutput": .bool(true)]
        if direction == "older", let cursor = page?.start { body["cursor"] = try .encode(cursor) }
        if direction == "newer", let cursor = page?.end { body["cursor"] = try .encode(cursor) }
        if direction == "refresh" {
            if let start = page?.start { body["cursor"] = try .encode(start) }
            if !following, let end = page?.end ?? frozenEnd { body["end"] = try .encode(end) }
        }
        return .object(body)
    }
}

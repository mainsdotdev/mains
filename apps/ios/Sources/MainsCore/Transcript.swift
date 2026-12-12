import Foundation

public struct TranscriptRow: Identifiable, Equatable, Sendable {
    public var plan: PlanProposal? { tool.flatMap(PlanProposal.init) }
    public enum Kind: String, Sendable { case prompt, response, tool, notice, media, subagents, browserActivity }
    public let id: String
    public let kind: Kind
    public let text: String
    public let date: Date
    public var live: Bool
    public let deferredArtifactID: Int?
    public var tool: ToolCall? = nil
    public var media: [TranscriptMedia] = []
    public var turnID: Int? = nil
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
    public var toolPresentation: ToolPresentation? { tool.map { ToolPresentation($0, status: toolDisplayStatus) } }
    var sourceID: Int? = nil
}

/// One bounded backend page plus ephemeral previews. Acknowledgements outlive page replacement.
public struct Transcript: Sendable {
    public private(set) var page: HistoryPage?
    private var streams: [String: TranscriptRow] = [:]
    private var childStreams: [String: SubagentMessagePreview] = [:]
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
    }

    public mutating func receive(_ payload: JSONValue) {
        let event = payload["event"], metadata = event["metadata"]
        guard event["type"].string == "artifact", let id = event["streamId"].string,
              !acknowledged.contains(id), !settled.contains(id) else { return }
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
        clearThoughts(); suppressStoredThoughts = true
    }
    private mutating func clearThoughts() { settled.formUnion(thoughts.keys); thoughts.removeAll() }
    public mutating func clearStreams() { streams.removeAll(); speechConnections.removeAll(); childStreams.removeAll(); clearThoughts(); suppressStoredThoughts = true }
    public mutating func closeVoice(_ connectionID: String) {
        for (id, owner) in speechConnections where owner == connectionID && streams[id]?.live == true {
            streams.removeValue(forKey: id); speechConnections.removeValue(forKey: id); settled.insert(id)
        }
    }

    public var subagents: [SessionSubagent] { SubagentProjection(calls: page?.toolCalls ?? []).agents }
    public func subagentFlow(for agent: SessionSubagent) -> SubagentFlow? {
        guard let page else { return nil }
        return SubagentProjection.flow(for: agent, page: page, previews: isHistorical ? [] : Array(childStreams.values), dates: streamDates)
    }

    private var activityTurn: (Date, Int?) -> Bool {
        let prompt = page?.artifacts.last { $0.kind == "user-prompt" && AgentActivity.foreground($0.metadata ?? .null) }
        let turnID = prompt.flatMap { Self.turnID($0.metadata ?? .null) } ?? page?.turns.last?.id
        return { date, candidateTurn in
            if let turnID, let candidateTurn { return candidateTurn == turnID }
            return prompt.map { date >= $0.createdAt } ?? true
        }
    }

    private func activeTool(in current: (Date, Int?) -> Bool) -> ToolCall? {
        // Avoid rebuilding the transcript for each reply delta. Only a possible
        // live tool requires the full display projection to exclude stale calls.
        guard page?.toolCalls.contains(where: { ["queued", "running"].contains($0.statusForDisplay()) }) == true else { return nil }
        return rows.last { $0.kind == .tool && $0.live && current($0.date, $0.turnID) }?.tool
    }

    var isStreamingReply: Bool {
        guard !isHistorical, !streams.isEmpty else { return false }
        let current = activityTurn
        return streams.values.contains { $0.live && !$0.voice && current($0.date, $0.turnID) } && activeTool(in: current) == nil
    }

    public var activity: AgentActivity? {
        guard !isHistorical else { return nil }
        let current = activityTurn
        if let tool = activeTool(in: current) { return AgentActivity(tool: tool) }
        if streams.values.contains(where: { $0.live && current($0.date, $0.turnID) }) { return nil }
        if let thought = thoughts.values.filter({ current($0.date, $0.turnID) }).max(by: { $0.sequence < $1.sequence }) {
            return AgentActivity(thinking: thought.text)
        }
        if !suppressStoredThoughts {
            for artifact in (page?.artifacts ?? []).reversed() where AgentActivity.foreground(artifact.metadata ?? .null) {
                if artifact.kind == "user-prompt" { break }
                guard current(artifact.createdAt, Self.turnID(artifact.metadata ?? .null)) else { continue }
                let text = artifact.content ?? ""
                if AgentActivity.thinking(kind: artifact.kind, metadata: artifact.metadata ?? .null), !text.isEmpty { return AgentActivity(thinking: text) }
                if artifact.kind == "log", let prefix = ["[thinking] ", "[reasoning] "].first(where: text.hasPrefix) {
                    return AgentActivity(thinking: String(text.dropFirst(prefix.count)))
                }
            }
        }
        return AgentActivity()
    }

    public mutating func setFollowing(_ value: Bool) {
        following = value && page?.hasNewer != true
        if following { frozenEnd = nil; isHistorical = false }
        else if frozenEnd == nil { frozenEnd = page?.end ?? page?.last?.exclusiveEnd }
    }

    public func rowID(for artifact: Artifact) -> String {
        promptIdentities[artifact.id]?.id ?? artifact.metadata?["streamId"].string.map { "stream:" + $0 } ?? "artifact:\(artifact.id)"
    }

    public var rows: [TranscriptRow] { projectedRows(forMate: false) }

    private func projectedRows(forMate: Bool, providerID: String? = nil) -> [TranscriptRow] {
        let artifacts = page?.artifacts ?? []
        let asyncHistory = forMate ? MateQuestion.asyncHistory(artifacts) : (questions: [:], representedReplies: [])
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
                let codex = providerID.map { $0 == "codex" } ?? (metadata["streamId"].string?.hasPrefix("codex-msg-") == true)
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
                guard metadata["level"].string == "error" || forMate && metadata["level"].string == "warn" else { return nil }
                if forMate && metadata["source"].string == "context_compaction" { return nil }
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
            return TranscriptRow(id: id, kind: kind, text: text, date: date, live: false,
                                 deferredArtifactID: mateTask == nil && questions.isEmpty && (metadata["mobileContentDeferred"].bool || metadata["mobileContentDeferred"]["chars"].number != nil) ? artifact.id : nil, media: media,
                                 turnID: Self.turnID(metadata), contextSkills: mates + files + ((try? metadata["skills"].decode([ContextSkill].self)) ?? []),
                                 delivery: identity == nil ? nil : .accepted,
                                 voiceTask: VoiceTaskLink.read(metadata["voiceTask"]), mateTask: mateTask, voice: metadata["voice"].bool,
                                 mateQuestions: questions, mateSetupTurns: setupTurns, sourceID: artifact.id)
        }
        let projection = SubagentProjection(calls: page?.toolCalls ?? [])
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
        // Historical pages never pull live output into an older reading position.
        if !isHistorical { rows += streams.values }
        let projected = Self.projectToolStatuses(rows.sorted(by: Self.ordered))
        // Match the desktop Mate transcript while leaving the full page available to approvals and history.
        guard forMate else { return projected }
        return projected.filter { row in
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

    private static func projectToolStatuses(_ rows: [TranscriptRow]) -> [TranscriptRow] {
        func inflight(_ row: TranscriptRow) -> Bool { row.tool.map { ["running", "queued"].contains($0.status) } ?? false }
        // Match desktop's demoteStaleRunningTools: later foreground output
        // retires earlier unfinished previews. The trailing parallel batch stays
        // live, even with partial output. Thinking/progress and child activity
        // are outside these rows and cannot finish a foreground call.
        guard let cut = rows.lastIndex(where: { $0.kind != .subagents && !inflight($0) }), cut > 0 else { return rows }
        return rows.enumerated().map { index, original in
            guard index < cut, inflight(original), let call = original.tool else { return original }
            var row = original
            row.toolDisplayStatus = "done"
            row.live = ["running", "queued"].contains(call.statusForDisplay(overriding: "done"))
            return row
        }
    }

    /// The optimistic prompt occupies its chronological slot from the first frame,
    /// then the durable artifact takes over that same identity without a second row.
    public func rows(pending: PendingMessage?, runID: String, forMate: Bool = false, providerID: String? = nil) -> [TranscriptRow] {
        var result = projectedRows(forMate: forMate, providerID: providerID)
        guard !isHistorical, let pending, !pending.isSteering, !pending.isQueueOwned, pending.runID == runID, page?.artifacts.contains(where: pending.matches) != true else { return result }
        result.append(TranscriptRow(id: "pending:" + pending.id, kind: .prompt, text: pending.text, date: pending.date,
                                    live: false, deferredArtifactID: nil, contextSkills: pending.contextSkills,
                                    delivery: pending.status, pendingAttachments: pending.attachments))
        return result.sorted(by: Self.ordered)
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

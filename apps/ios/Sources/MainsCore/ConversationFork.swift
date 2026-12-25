import Foundation

/// A fork starts a new provider session. Its receipt must survive an unknown
/// response without becoming an optimistic message in the source conversation.
public struct PendingFork: Sendable {
    public enum Status: Equatable, Sendable { case sending, uncertain }
    public let sourceRunID: String
    public var status: Status
    let commandID: String
    let payload: JSONValue
    let owner: Int
    public var id: String { commandID }
}

public enum TranscriptForkAnchor: Equatable, Sendable {
    case latest
    case through(String)
    case claudeMessage(Int)

    public var lastTurnID: String? {
        if case .through(let id) = self { return id }
        return nil
    }

    /// Use persisted turn ownership even on an older page. Multiple text
    /// chunks (or progress updates) still produce only one action per turn.
    public static func targets(in rows: [TranscriptRow], page: HistoryPage?, providerID: String,
                               active: Bool, hasLocalContinuation: Bool, supportsClaudeMessageFork: Bool = false) -> [String: Self] {
        guard let page, !["antigravity", "pi"].contains(providerID), !Provider.isRetired(providerID) else { return [:] }
        let priorTurns = Set(page.turns.filter { $0.metadata?["priorSession"].bool == true }.map(\.id))
        let claude = providerID == "claude_code" && supportsClaudeMessageFork
        guard providerID == "codex" || claude else {
            guard let row = rowID(in: rows, atLatest: !page.hasNewer, active: active,
                                  hasLocalContinuation: hasLocalContinuation) else { return [:] }
            if let turn = rows.first(where: { $0.id == row })?.turnID, priorTurns.contains(turn) { return [:] }
            return [row: .latest]
        }
        var completed: [Int: RunTurn] = [:]
        for turn in page.turns where turn.status == "completed" { completed[turn.id] = turn }
        var details: [Int: JSONValue] = [:]
        for artifact in page.artifacts where artifact.kind == "report" { details[artifact.id] = artifact.metadata }
        var targets: [String: Self] = [:], seenIDs = Set<String>(), seenTurns = Set<Int>()
        for row in rows.reversed() where row.kind == .response && !row.live && !row.voice {
            guard let source = row.sourceID, let meta = details[source] else { continue }
            if let id = row.turnID, priorTurns.contains(id) { continue }
            let inherited = meta["forkHistory"].bool
            let turn = row.turnID.flatMap { completed[$0] }
            if claude {
                guard source > 0, meta["source"].string == "assistant.message",
                      let message = meta["providerMessageId"].string, !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      !meta["streaming"].bool, !meta["voice"].bool, meta["voiceWorkId"] == .null,
                      !meta["isFromSubagent"].bool, meta["parentToolCallId"].string == nil,
                      meta["parentToolUseId"].string == nil, meta["agentId"].string == nil,
                      meta["messagePhase"].string == nil || meta["messagePhase"].string == "final_answer" else { continue }
                if inherited {
                    guard seenIDs.insert(message).inserted else { continue }
                } else {
                    guard let turn, seenTurns.insert(turn.id).inserted else { continue }
                }
                targets[row.id] = .claudeMessage(source)
            } else {
                guard meta["messagePhase"].string != "commentary",
                      ["agent_message", "assistant.message"].contains(meta["source"].string ?? "") else { continue }
                let native = inherited ? meta["forkTurnId"].string : turn?.metadata?["providerTurnId"].string
                guard let id = native, !id.isEmpty, seenIDs.insert(id).inserted else { continue }
                targets[row.id] = .through(id)
            }
        }
        return targets
    }

    /// Providers without per-turn forks can only branch the current session.
    public static func rowID(in rows: [TranscriptRow], atLatest: Bool, active: Bool, hasLocalContinuation: Bool) -> String? {
        guard atLatest else { return nil }
        let boundary = active && !hasLocalContinuation ? rows.lastIndex(where: { $0.kind == .prompt }) ?? 0 : rows.count
        return rows.prefix(boundary).last { $0.kind == .response && !$0.live }?.id
    }
}

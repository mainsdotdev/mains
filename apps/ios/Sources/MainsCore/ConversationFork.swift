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

    public var lastTurnID: String? {
        if case .through(let id) = self { return id }
        return nil
    }

    /// Use persisted turn ownership even on an older page. Multiple text
    /// chunks (or progress updates) still produce only one action per turn.
    public static func targets(in rows: [TranscriptRow], page: HistoryPage?, providerID: String,
                               active: Bool, hasLocalContinuation: Bool) -> [String: Self] {
        guard let page else { return [:] }
        guard providerID == "codex" else {
            guard let row = rowID(in: rows, atLatest: !page.hasNewer, active: active,
                                  hasLocalContinuation: hasLocalContinuation) else { return [:] }
            return [row: .latest]
        }
        var completed: [Int: String] = [:]
        for turn in page.turns where turn.status == "completed" {
            completed[turn.id] = turn.metadata?["providerTurnId"].string
        }
        var details: [Int: JSONValue] = [:]
        for artifact in page.artifacts where artifact.kind == "report" { details[artifact.id] = artifact.metadata }
        var targets: [String: Self] = [:], seen = Set<String>()
        for row in rows.reversed() where row.kind == .response && !row.live && !row.voice {
            guard let source = row.sourceID, let meta = details[source],
                  meta["messagePhase"].string != "commentary",
                  ["agent_message", "assistant.message"].contains(meta["source"].string ?? "") else { continue }
            let native = meta["forkHistory"].bool ? meta["forkTurnId"].string : row.turnID.flatMap { completed[$0] }
            guard let id = native, !id.isEmpty, seen.insert(id).inserted else { continue }
            targets[row.id] = .through(id)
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

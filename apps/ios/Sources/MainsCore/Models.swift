import Foundation

public struct PairingLink: Equatable, Sendable {
    public let code: String
    public let name: String
    public let endpoints: [URL]

    public init(_ input: String) throws {
        guard let url = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              ["mains", "mains-dev", "mains-preview", "mains-native"].contains(url.scheme ?? ""),
              url.host == "pair", let fragment = url.percentEncodedFragment else { throw MainsError.invalidLink }
        var code = "", name = "", endpoints: [URL] = []
        for entry in fragment.split(separator: "&") {
            let parts = entry.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            func decoded(_ text: Substring) -> String {
                let plus = text.replacingOccurrences(of: "+", with: " ")
                return plus.removingPercentEncoding ?? plus
            }
            let key = decoded(parts[0]), value = parts.count > 1 ? decoded(parts[1]) : ""
            if key == "code" { code = value }
            if key == "name" { name = value }
            if key == "endpoint", let endpoint = URL(string: value),
               ["http", "https"].contains(endpoint.scheme?.lowercased() ?? ""), endpoint.host != nil,
               endpoint.user == nil, endpoint.password == nil, endpoint.fragment == nil, endpoint.query == nil,
               !endpoints.contains(endpoint) { endpoints.append(endpoint) }
        }
        guard !code.isEmpty, !endpoints.isEmpty else { throw MainsError.invalidLink }
        self.code = code
        self.name = name.isEmpty ? "Mains" : name
        self.endpoints = endpoints
    }
}

public struct BackendDescriptor: Codable, Equatable, Sendable {
    public let backendId: String
    public let name: String
    public let appVersion: String
    public let protocolVersion: Int
    public let capabilities: [String]
    public let serverTime: String
    public var homeCardRevision: String? = nil
}

public struct MobileGoalSummary: Codable, Equatable, Sendable {
    public let objective: String
    public let status: String
    public let tokensUsed: Int?
    public let timeUsedSeconds: Int?
    public var revision: String?
    public var objectiveTruncated: Bool?
}

public enum MobileGoalChange: Sendable {
    case edit(String), pause, resume, clear
}

public struct PairedBackend: Codable, Equatable, Sendable {
    public let descriptor: BackendDescriptor
    public let endpoints: [URL]
    public let deviceId: String
    public let deviceToken: String
    // Local metadata; older saved pairings have no timestamp.
    public var pairedAt: Date? = nil
}

public struct ConversationTarget: Equatable, Sendable {
    public let providerId: String
    public let spaceId: String?

    var payload: JSONValue {
        .object(["providerId": .string(providerId), "spaceId": spaceId.map(JSONValue.string) ?? .null])
    }
}

public struct Conversation: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let accountId: String
    public let providerId: String
    public let mode: String
    public let spaceId: String?
    public var assistantId: String? = nil
    public var workspaceId: String? = nil
    public var collectionId: String? = nil
    public var chatSectionId: String? = nil
    public var pinnedAt: Date? = nil
    public let title: String?
    public var status: String
    public let model: String?
    public var configSnapshot: JSONValue? = nil
    public let isArchived: Bool
    public let isReplica: Bool?
    public let lastError: String?
    public let createdAt: Date
    public let updatedAt: Date
    public var displayTitle: String {
        let label = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return label.isEmpty ? "Untitled chat" : label
    }
    public var isReadOnly: Bool { isReplica == true || Provider.isRetired(providerId) }
    public var isActive: Bool { status == "queued" || status == "running" }
    public var target: ConversationTarget { .init(providerId: providerId, spaceId: spaceId) }
    public var previousProviderIds: [String]? = nil
    /// In last-use order. Draw the current provider last, in front.
    public var providerIDs: [String] {
        var seen: Set<String> = [providerId]
        return (previousProviderIds ?? []).filter { !$0.isEmpty && seen.insert($0).inserted } + [providerId]
    }
    public var forkUnavailable: Bool? = nil
    public var handoffUnavailable: Bool? = nil
    public var isPinnableChat: Bool {
        assistantId == nil && (mode == "work" || mode == "chat" || (mode == "developer" && workspaceId != nil))
    }
    public var supportsSteering: Bool { ["codex", "claude_code", "antigravity"].contains(providerId) }
    public var canSteer: Bool { status == "running" && supportsSteering && isReplica != true }
    public var canFork: Bool { !["antigravity", "pi"].contains(providerId) && forkUnavailable != true && !isActive && !isReadOnly && !isArchived && archivedReplyError == nil }
    public var archivedReplyError: String? {
        // A provider-archived chat is distinct from Mains' isArchived flag.
        // The backend currently exposes this state through its normalized error.
        guard providerId == "codex", status == "failed", let lastError,
              lastError.hasPrefix("This chat is archived in Codex.") else { return nil }
        return lastError
    }
}

public struct Space: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let providerId: String
    public var mode: String
    public let model: String?
    public let isArchived: Bool?
    public var icon: String? = nil
    public var sortOrder: Int? = nil
}

public struct Workspace: Codable, Equatable, Identifiable, Sendable {
    public struct Metadata: Codable, Equatable, Sendable {
        public struct Worktree: Codable, Equatable, Sendable { public let enabled: Bool? }
        public let worktree: Worktree?
        public let lastBranch: String?
    }
    public var metadata: Metadata? = nil
    public let id: String
    public let name: String
    public let isArchived: Bool
    public let isReplica: Bool?
    public var projectId: String? = nil
    public var baseBranch: String? = nil
    public var pinnedAt: Date? = nil
    public var rootPath: String? = nil
    public var status: String? = nil
    public var updatedAt: Date? = nil
}

public struct HistoryCursor: Codable, Hashable, Sendable {
    public let timestamp: Double
    public let source: String
    public var id: Int
    public var exclusiveEnd: Self { var next = self; next.id += 1; return next }
}

public struct Artifact: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let runId: String
    public let kind: String
    public let content: String?
    public let metadata: JSONValue?
    public let createdAt: Date
    public var path: String? = nil
    public var contentHash: String? = nil
    public init(id: Int, runId: String, kind: String, content: String?, metadata: JSONValue?, createdAt: Date, path: String? = nil, contentHash: String? = nil) {
        self.id = id; self.runId = runId; self.kind = kind; self.content = content; self.metadata = metadata; self.createdAt = createdAt; self.path = path
        self.contentHash = contentHash
    }
    private enum CodingKeys: String, CodingKey { case id, runId, kind, content, metadata, createdAt, path, contentHash }
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id); runId = try c.decode(String.self, forKey: .runId); kind = try c.decode(String.self, forKey: .kind)
        content = try c.decodeWireIfPresent(String.self, forKey: .content); metadata = try c.decodeIfPresent(JSONValue.self, forKey: .metadata)
        createdAt = try c.decode(Date.self, forKey: .createdAt); path = try c.decodeWireIfPresent(String.self, forKey: .path)
        contentHash = try c.decodeWireIfPresent(String.self, forKey: .contentHash)
    }
}

public struct ToolCall: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let toolName: String
    public let status: String
    public let createdAt: Date
    public var input: JSONValue? = nil
    public var output: JSONValue? = nil
    public var error: String? = nil
    public var startedAt: Date? = nil
    public var endedAt: Date? = nil
    public var parentToolCallId: String? = nil
    public var toolId: String? = nil
    public var metadata: JSONValue? = nil

    private enum CodingKeys: String, CodingKey { case id, toolName, status, createdAt, input, output, error, startedAt, endedAt, parentToolCallId, toolId, metadata }
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id); toolName = try c.decode(String.self, forKey: .toolName)
        status = try c.decode(String.self, forKey: .status); createdAt = try c.decode(Date.self, forKey: .createdAt)
        input = try c.decodeIfPresent(JSONValue.self, forKey: .input); output = try c.decodeIfPresent(JSONValue.self, forKey: .output)
        error = try c.decodeWireIfPresent(String.self, forKey: .error)
        startedAt = try c.decodeWireIfPresent(Date.self, forKey: .startedAt); endedAt = try c.decodeWireIfPresent(Date.self, forKey: .endedAt)
        parentToolCallId = try c.decodeWireIfPresent(String.self, forKey: .parentToolCallId)
        toolId = try c.decodeWireIfPresent(String.self, forKey: .toolId)
        metadata = try c.decodeIfPresent(JSONValue.self, forKey: .metadata)
    }
}

public struct RunTurn: Codable, Equatable, Sendable {
    public let id: Int
    public let status: String
    public var model: String? = nil
    public var turnIndex: Int? = nil
    public var startedAt: Date? = nil
    public var endedAt: Date? = nil
    public var createdAt: Date? = nil
    public var changes: RunTurnChanges? = nil
    public var metadata: JSONValue? = nil
    private enum CodingKeys: String, CodingKey { case id, status, model, turnIndex, startedAt, endedAt, createdAt, changes, metadata }
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id); status = try c.decode(String.self, forKey: .status)
        model = try c.decodeWireIfPresent(String.self, forKey: .model); turnIndex = try c.decodeWireIfPresent(Int.self, forKey: .turnIndex)
        startedAt = try c.decodeWireIfPresent(Date.self, forKey: .startedAt); endedAt = try c.decodeWireIfPresent(Date.self, forKey: .endedAt)
        createdAt = try c.decodeWireIfPresent(Date.self, forKey: .createdAt); changes = try c.decodeWireIfPresent(RunTurnChanges.self, forKey: .changes)
        metadata = try c.decodeIfPresent(JSONValue.self, forKey: .metadata)
    }
}

public struct HistoryPage: Codable, Equatable, Sendable {
    public let artifacts: [Artifact]
    public let toolCalls: [ToolCall]
    public let turns: [RunTurn]
    public let start: HistoryCursor?
    public let end: HistoryCursor?
    public let last: HistoryCursor?
    public let hasOlder: Bool
    public let hasNewer: Bool
    public var activity: HistoryActivityRange? = nil
}

/// One confirmed live window. Only its complete page can enter the offline cache.
struct HistoryWindowRead: Sendable {
    let page: HistoryPage
    let token: String?
    let unchanged: Bool

    static func request(_ payload: JSONValue, base: Self?) -> JSONValue {
        var body = payload.objectValue
        var sync: [String: JSONValue] = ["version": .number(1)]
        if let token = base?.token { sync["base"] = .string(token) }
        body["historySync"] = .object(sync)
        return .object(body)
    }

    private struct Order: Decodable {
        let artifacts: [Int]
        let toolCalls: [Int]
        let turns: [Int]
    }

    init(_ response: JSONValue, runID: String, base: Self?) throws {
        let rows = try response.decode(HistoryPage.self)
        guard let sync = response.objectValue["historySync"] else {
            // Older computers send a complete page even if a base was offered.
            page = rows; token = nil; unchanged = false
            return
        }
        guard sync["version"] == .number(1), let next = sync["token"].string,
              !next.isEmpty, next.utf16.count <= 64,
              rows.artifacts.allSatisfy({ $0.runId == runID }) else { throw MainsError.invalidReply }
        token = next
        if sync.objectValue["base"] == nil && sync.objectValue["order"] == nil {
            guard Set(rows.artifacts.map(\.id)).count == rows.artifacts.count,
                  Set(rows.toolCalls.map(\.id)).count == rows.toolCalls.count,
                  Set(rows.turns.map(\.id)).count == rows.turns.count else { throw MainsError.invalidReply }
            page = rows; unchanged = false
            return
        }
        guard let base, let expected = base.token, sync["base"].string == expected else { throw MainsError.invalidReply }
        let order = try sync["order"].decode(Order.self)
        page = HistoryPage(
            artifacts: try Self.merge(rows.artifacts, into: base.page.artifacts, order: order.artifacts, id: \.id),
            toolCalls: try Self.merge(rows.toolCalls, into: base.page.toolCalls, order: order.toolCalls, id: \.id),
            turns: try Self.merge(rows.turns, into: base.page.turns, order: order.turns, id: \.id),
            start: rows.start, end: rows.end, last: rows.last, hasOlder: rows.hasOlder, hasNewer: rows.hasNewer, activity: rows.activity)
        unchanged = rows.artifacts.isEmpty && rows.toolCalls.isEmpty && rows.turns.isEmpty && page == base.page
    }

    private static func merge<Row>(_ changes: [Row], into previous: [Row], order: [Int], id: KeyPath<Row, Int>) throws -> [Row] {
        if changes.isEmpty && order.elementsEqual(previous.lazy.map { $0[keyPath: id] }) { return previous }
        // Omitted IDs are deletions. Each supplied row must be consumed exactly once.
        var rows: [Int: Row] = [:]
        for row in previous { rows[row[keyPath: id]] = row }
        var changed = Set<Int>()
        for row in changes {
            let key = row[keyPath: id]
            guard changed.insert(key).inserted else { throw MainsError.invalidReply }
            rows[key] = row
        }
        let result = try order.map { key in
            guard let row = rows.removeValue(forKey: key) else { throw MainsError.invalidReply }
            changed.remove(key)
            return row
        }
        guard changed.isEmpty else { throw MainsError.invalidReply }
        return result
    }
}

public struct HistoryActivityRange: Codable, Equatable, Identifiable, Sendable {
    public let start: HistoryCursor
    public let end: HistoryCursor
    public let omittedCount: Int
    public var id: String { "\(start.timestamp):\(start.source):\(start.id):\(end.timestamp):\(end.source):\(end.id)" }
}

public enum Provider {
    // Older paired computers and saved transcripts can still supply this ID.
    public static func isRetired(_ id: String) -> Bool { id == "copilot_cli" }

    public static func name(_ id: String) -> String {
        switch id {
        case "codex": "Codex"
        case "claude_code": "Claude Code"
        case "copilot_cli": "GitHub Copilot"
        case "cursor": "Cursor"
        case "opencode": "OpenCode"
        case "pi": "Pi"
        case "antigravity": "Antigravity"
        default: id
        }
    }
    public static func recipient(_ id: String) -> String {
        switch id {
        case "codex": "OpenAI"
        case "claude_code": "Anthropic"
        case "copilot_cli": "GitHub and its selected model provider"
        case "cursor": "Anysphere and its selected model provider"
        case "pi": "the model provider selected in Pi"
        case "antigravity": "Google Antigravity and its selected model provider"
        default: "the model provider configured on your computer"
        }
    }
    public static func privacyURL(_ id: String) -> URL? {
        let value = switch id {
        case "codex": "https://openai.com/policies/privacy-policy/"
        case "claude_code": "https://www.anthropic.com/legal/privacy"
        case "copilot_cli": "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement"
        case "cursor": "https://cursor.com/privacy"
        case "pi": "https://docs.earendil.com/pi/latest/providers"
        case "antigravity": "https://antigravity.google/terms"
        default: "https://opencode.ai/docs/"
        }
        return URL(string: value)
    }
}

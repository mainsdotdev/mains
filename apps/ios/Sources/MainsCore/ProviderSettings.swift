import Foundation

public enum MobileProvider: String, CaseIterable, Codable, Identifiable, Sendable {
    case claude = "claude_code", codex, copilot = "copilot_cli", cursor, opencode, antigravity, pi
    // Keep old usage replies decodable while limiting selectable providers.
    public static let selectable = allCases.filter { !Provider.isRetired($0.rawValue) }
    public var id: String { rawValue }
    public var showsAccount: Bool { self != .copilot }
    public var showsUsage: Bool { self == .claude || self == .codex || self == .copilot }
}

public enum ClaudeOutputStyle: String, CaseIterable, Sendable {
    case inherited = "", standard = "default", proactive = "Proactive", concise = "Concise"
    case explanatory = "Explanatory", learning = "Learning"

    var payload: JSONValue { self == .inherited ? .null : .string(rawValue) }
}

public struct MobileProviderSettings: Decodable, Sendable {
    public struct Account: Decodable, Sendable {
        public let title: String
        public let detail: String?
        public let plan: String?
    }

    public struct CLI: Decodable, Sendable {
        public let installed: Bool?
        public let version: String?
        public let channel: String?
        public let updatesWithMains: Bool?
        public let compatibility: String?
        public let minimumVersion: String?
        public let outdated: Bool?
    }

    public struct Usage: Decodable, Sendable {
        public struct Window: Decodable, Sendable {
            public let label: String
            public let group: String?
            public let usedPercent: Double
            public let resetsAt: TimeInterval?
            public let used: Double?
            public let total: Double?

            public var remainingPercent: Double { max(0, min(100, 100 - usedPercent)) }

            public func readout(for provider: MobileProvider, locale: Locale = .current) -> String {
                if provider == .copilot, let used, let total {
                    return "\(max(0, total - used).formatted(.number.locale(locale))) / \(total.formatted(.number.locale(locale)))"
                }
                let digits = provider == .claude ? 1 : 0
                let percent = remainingPercent.formatted(.number.precision(.fractionLength(0...digits)).locale(locale))
                return "\(percent)% left"
            }
        }

        public struct Spending: Decodable, Sendable {
            public let group: String?
            public let label: String
            public let amount: String?
            public let usedPercent: Double?
            public let resetsAt: TimeInterval?
            public let reached: Bool?
        }

        public let windows: [Window]
        public let spending: [Spending]?
        public let resetCredits: Int?
        public let resetCreditsExpireAt: TimeInterval?
        public let ordinaryUsageAllowed: Bool?
    }

    public let id: MobileProvider
    public let enabled: Bool
    public let antigravityPermissionModes: [String]?
    public let accountReported: Bool
    public let account: Account?
    public let cli: CLI
    public let usage: Usage?
    public let outputStyle: String?

    private enum CodingKeys: String, CodingKey { case id, enabled, antigravityPermissionModes, account, cli, usage, outputStyle }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(MobileProvider.self, forKey: .id)
        enabled = try values.decode(Bool.self, forKey: .enabled)
        antigravityPermissionModes = try values.decodeIfPresent([String].self, forKey: .antigravityPermissionModes)
        accountReported = values.contains(.account)
        account = try values.decodeIfPresent(Account.self, forKey: .account)
        cli = try values.decode(CLI.self, forKey: .cli)
        usage = try values.decodeIfPresent(Usage.self, forKey: .usage)
        outputStyle = try values.decodeIfPresent(String.self, forKey: .outputStyle)
    }
}

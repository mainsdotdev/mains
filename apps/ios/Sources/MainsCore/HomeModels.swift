import Foundation

public enum HomeCardProvider: String, CaseIterable, Codable, Sendable {
    case codex
    case claude = "claude_code"

    var cacheKey: String {
        self == .codex ? HomeCardSnapshot.cacheKey : HomeCardSnapshot.cacheKey + ":" + rawValue
    }

    func arguments(_ values: [JSONValue] = []) -> [JSONValue] {
        self == .codex ? values : values + [.string(rawValue)]
    }

    public func generationModels(from catalog: [ModelChoice]) -> [ModelChoice] {
        let models = catalog.filter { $0.id != "automatic" && $0.id != "previews" }

        // Match the catalogue family lookup in desktop's model-display.ts.
        func tokens(_ value: String) -> [Substring] {
            value.lowercased().split { $0.isWhitespace || "-_[]".contains($0) }
        }
        func family(_ value: String) -> String? {
            let parts = tokens(value)
            return ["fable", "sonnet", "opus", "haiku"].first { parts.contains(Substring($0)) }
        }
        let preferred = models.filter { model in
            if self == .codex {
                let parts = tokens(model.id + " " + model.displayName)
                return parts.contains("luna") || parts.contains("terra")
            }
            let name = family(model.id) ?? family(model.displayName)
            return name == "haiku" || name == "sonnet"
        }
        return preferred.isEmpty ? models : preferred
    }
}

public struct HomeCard: Identifiable, Equatable, Sendable {
    public struct Source: RawRepresentable, Codable, Hashable, CaseIterable, Sendable {
        public static let linear = Source(legacy: "linear")
        public static let gmail = Source(legacy: "gmail")
        public static let allCases = [linear, gmail]
        public let rawValue: String

        private init(legacy: String) { rawValue = legacy }
        public init?(rawValue: String) {
            guard rawValue == "linear" || rawValue == "gmail" ||
                    (rawValue.utf8.count == 39 && rawValue.range(of: #"^plugin-[a-f0-9]{32}$"#, options: .regularExpression) != nil) else { return nil }
            self.rawValue = rawValue
        }
        public init(from decoder: any Decoder) throws {
            let value = try decoder.singleValueContainer()
            guard let source = Self(rawValue: try value.decode(String.self)) else {
                throw DecodingError.dataCorruptedError(in: value, debugDescription: "Invalid Home Card source")
            }
            self = source
        }
        public func encode(to encoder: any Encoder) throws {
            var value = encoder.singleValueContainer()
            try value.encode(rawValue)
        }
    }

    public let id: String
    public let source: Source
    public let title: String
    public let summary: String
    public let url: URL
    public let updatedAt: Date
    public let presentation: Presentation?
    public var contentVersion: String? = nil
    public var plugin: String? = nil
    public var pluginIcon: Data? = nil

    var completionKey: HomeCardCompletionKey? {
        guard let contentVersion, contentVersion.utf8.count == 64 else { return nil }
        return .init(source: source, id: String(id.dropFirst(source.rawValue.count + 1)), contentVersion: contentVersion)
    }

    public struct Presentation: Codable, Equatable, Sendable {
        public let title: String
        public internal(set) var summary: String
        public let action: String
        public let priority: Int
        public let artworkSubject: String?
        public var image: HomeCardImage?
        public let sourceLabel: String?

        var valid: Bool {
            !title.isEmpty && title.unicodeScalars.count <= 140 &&
            summary.unicodeScalars.count <= 320 &&
            !action.isEmpty && action.unicodeScalars.count <= 36 && (0..<HomeCardSnapshot.rankingLimit).contains(priority)
        }
    }
}

struct HomeCardCompletionKey: Codable, Hashable, Sendable {
    let source: HomeCard.Source
    let id: String
    let contentVersion: String

    var cardID: String { "\(source.rawValue):\(id)" }
}

public struct HomeCardChange: Codable, Equatable, Sendable {
    var commandID = UUID().uuidString
    let key: HomeCardCompletionKey
    let done: Bool
    var provider: HomeCardProvider?

    var effectiveProvider: HomeCardProvider { provider ?? .codex }

    var args: [JSONValue] {
        effectiveProvider.arguments([.object(["source": .string(key.source.rawValue), "id": .string(key.id),
                                              "contentVersion": .string(key.contentVersion), "done": .bool(done)])])
    }
}

struct ManagedHomeCardFeed: Decodable, Sendable {
    let revision: String
    let enabled: Bool?
    let snapshot: HomeCardSnapshot?
    let sourceLimit: Int?
    let pluginSources: [String: HomeCardSnapshot.SourceSnapshot]?
}

public struct ManagedHomeCardSettings: Codable, Equatable, Sendable {
    public static let sourceLimit = 5
    public var enabled: Bool
    public var sources: [HomeCard.Source]
    public var model: String?
    public var language: String?
    public let timeZone: String
    public let revision: String

    var payload: JSONValue {
        var values: [String: JSONValue] = [
            "enabled": .bool(enabled), "sources": .array(sources.map { .string($0.rawValue) }),
            "language": .string(language ?? "en"), "revision": .string(revision),
        ]
        if let model { values["model"] = .string(model) }
        return .object(values)
    }
}

public struct HomeCardSourceOption: Decodable, Identifiable, Sendable {
    public let id: HomeCard.Source
    public let name: String
}

// Match the backend's mobile-home-card-copy rules for saved and older-host cards.
private enum HomeCardCopy {
    private static let words = try! NSRegularExpression(pattern: #"[\p{L}\p{N}\p{M}]+"#)

    static func summary(_ value: String, title: String) -> String {
        let plain = value
            .replacingOccurrences(of: #"(?i)&lt;(?=/?(?:linear-|img\b))"#, with: "<", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)(</?(?:linear-[a-z]+|img)\b[^<>]*?)&gt;"#, with: "$1>", options: .regularExpression)
            .replacingOccurrences(of: #"(?is)<linear-(image|attachment|file|video|embed)\b[^>]*(?:>.*?(?:</linear-\1\s*>|$)|$)"#,
                                   with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)!\[[^\]\r\n]*\]\([^\r\n)]*(?:\)|$)|<img\b[^>]*(?:>|$)"#,
                                   with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)https?://uploads\.linear\.app/[^\s<>"')]+|[\p{Cc}\u202a-\u202e\u2066-\u2069]+"#,
                                   with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let heading = title as NSString
        let headingWords = words.matches(in: title, range: NSRange(location: 0, length: heading.length))
        guard !headingWords.isEmpty else { return plain }
        let prose = plain as NSString
        let prefix = words.matches(in: plain, range: NSRange(location: 0, length: prose.length)).prefix(headingWords.count)
        guard let last = prefix.last, prefix.count == headingWords.count,
              zip(headingWords, prefix).allSatisfy({ left, right in
                  heading.substring(with: left.range).precomposedStringWithCompatibilityMapping.lowercased()
                      == prose.substring(with: right.range).precomposedStringWithCompatibilityMapping.lowercased()
              }) else { return plain }
        let rest = prose.substring(from: NSMaxRange(last.range))
        let content = rest.replacingOccurrences(of: #"^[\s:;,.!?·|–—-]+"#, with: "", options: .regularExpression)
        let headingBreak = rest.range(of: #"^\s*[:.!?·|–—-]"#, options: .regularExpression) != nil ||
            (headingWords.count >= 3 && content.range(of: #"^\p{Lu}"#, options: .regularExpression) != nil)
        if headingBreak || content.isEmpty {
            return content
        }
        return plain
    }
}

public struct HomeCardImage: Codable, Equatable, Sendable {
    public let mime: String
    public let data: String
    public let width: Int
    public let height: Int

    public var bytes: Data? {
        let limit = 128 * 1024
        guard (1...256).contains(width), (1...256).contains(height),
              data.utf8.count <= ((limit + 2) / 3) * 4,
              let bytes = Data(base64Encoded: data), bytes.count <= limit else { return nil }
        if mime == "image/png", bytes.starts(with: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) { return bytes }
        if mime == "image/jpeg", bytes.starts(with: [0xff, 0xd8, 0xff]) { return bytes }
        return nil
    }
}

public struct HomeCardPreferences: Codable, Equatable, Sendable {
    public var enabled = true
    public var sources = HomeCard.Source.allCases
    /// Nil uses the connector data directly; "automatic" uses Codex's default model.
    public var model: String?

    public init() {}
}

struct HomeCardSnapshot: Codable, Equatable, Sendable {
    static let cacheKey = "home:cards:v1"
    private static let cardsPerSource = 3
    private static let displayLimit = 3
    private static let sourceLimit = 5
    static let rankingLimit = cardsPerSource * sourceLimit

    struct SourceSnapshot: Codable, Equatable, Sendable {
        struct Item: Codable, Equatable, Sendable {
            let id: String
            let title: String
            var summary: String
            let url: String
            var presentation: HomeCard.Presentation? = nil
            var contentVersion: String? = nil
        }
        let updatedAt: Date
        var cards: [Item]
        var available: Bool? = nil
        var plugin: String? = nil
        var pluginIcon: HomeCardImage? = nil

        func bounded(for source: HomeCard.Source) -> Self {
            var seen = Set<String>()
            let items = cards.prefix(HomeCardSnapshot.cardsPerSource).compactMap { card -> Item? in
                guard !card.id.isEmpty, card.id.utf8.count <= 640,
                      !card.title.isEmpty, card.title.unicodeScalars.count <= 180,
                      card.summary.unicodeScalars.count <= 240,
                      card.url.utf8.count <= 2_048, let url = URLComponents(string: card.url),
                      url.scheme == "https", url.user == nil, url.password == nil, url.port == nil else { return nil }
                let valid = switch source {
                case .linear: url.host == "linear.app" && url.path.contains("/issue/")
                case .gmail: url.host == "mail.google.com" && url.path.hasPrefix("/mail/")
                default: url.host.map { value in
                    let host = value.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
                    return host.contains(".") && !host.hasSuffix(".local") && !host.hasSuffix(".localhost") &&
                    host.utf8.contains { (97...122).contains($0) || (65...90).contains($0) }
                } ?? false
                }
                guard valid, seen.insert(card.id).inserted else { return nil }
                var cleaned = card
                cleaned.summary = HomeCardCopy.summary(card.summary, title: card.title)
                if var presentation = card.presentation {
                    presentation.summary = HomeCardCopy.summary(presentation.summary, title: presentation.title)
                    cleaned.presentation = presentation
                }
                return cleaned
            }
            let icon = pluginIcon.flatMap { icon in
                icon.width <= 64 && icon.height <= 64 && (icon.bytes?.count ?? .max) <= 32 * 1024 ? icon : nil
            }
            return SourceSnapshot(updatedAt: updatedAt, cards: items, available: available, plugin: plugin, pluginIcon: icon)
        }

        func keepingImages(from previous: Self?) -> Self {
            guard let previous else { return self }
            var update = self
            for index in update.cards.indices {
                let card = update.cards[index]
                guard card.presentation?.image == nil,
                      let old = previous.cards.first(where: {
                          $0.id == card.id && $0.url == card.url && $0.title == card.title && $0.summary == card.summary
                      })?.presentation,
                      let image = old.image else { continue }
                if card.presentation == nil { update.cards[index].presentation = old }
                else if card.presentation?.artworkSubject == old.artworkSubject {
                    update.cards[index].presentation?.image = image
                }
            }
            return update
        }

        func displayCards(for source: HomeCard.Source) -> [HomeCard] {
            let icon = pluginIcon?.bytes
            return cards.compactMap { card in
                guard let url = URL(string: card.url) else { return nil }
                return HomeCard(id: "\(source.rawValue):\(card.id)", source: source, title: card.title,
                                summary: card.summary, url: url, updatedAt: updatedAt,
                                presentation: card.presentation.flatMap { $0.valid ? $0 : nil }, contentVersion: card.contentVersion,
                                plugin: plugin, pluginIcon: icon)
            }
        }
    }

    var linear: SourceSnapshot?
    var gmail: SourceSnapshot?
    var pluginSources: [String: SourceSnapshot]?
    var managedRevision: String?
    var managedSourceLimit: Int?
    var managedEnabled: Bool?

    mutating func apply(_ update: Self) {
        if let linear = update.linear { self.linear = linear.bounded(for: .linear).keepingImages(from: self.linear) }
        if let gmail = update.gmail { self.gmail = gmail.bounded(for: .gmail).keepingImages(from: self.gmail) }
        if let plugins = update.pluginSources {
            pluginSources = [:]
            for key in plugins.keys.sorted().prefix(Self.sourceLimit) {
                guard let source = HomeCard.Source(rawValue: key), key.hasPrefix("plugin-") else { continue }
                pluginSources?[key] = plugins[key]?.bounded(for: source)
            }
        }
    }

    func sourceAvailable(_ source: HomeCard.Source) -> Bool? {
        let snapshot = source == .linear ? linear : gmail
        return snapshot?.available ?? (snapshot?.cards.isEmpty == false ? true : nil)
    }

    mutating func restrict(_ preferences: HomeCardPreferences, keepPresentation: Bool) {
        pluginSources = nil
        if !preferences.sources.contains(.linear) || !preferences.enabled { linear?.cards = [] }
        if !preferences.sources.contains(.gmail) || !preferences.enabled { gmail?.cards = [] }
        if !keepPresentation {
            for index in linear?.cards.indices ?? 0..<0 { linear?.cards[index].presentation = nil }
            for index in gmail?.cards.indices ?? 0..<0 { gmail?.cards[index].presentation = nil }
        }
    }

    var displayCards: [HomeCard] {
        let issues = linear?.displayCards(for: .linear) ?? []
        let messages = gmail?.displayCards(for: .gmail) ?? []
        let pluginCards = (pluginSources ?? [:]).sorted { $0.key < $1.key }.compactMap { key, value in
            HomeCard.Source(rawValue: key).map { value.displayCards(for: $0) }
        }
        let bySource = [issues, messages] + pluginCards
        let ranked = bySource.flatMap { $0 }.filter { $0.presentation != nil }
            .sorted { ($0.presentation?.priority ?? Self.rankingLimit) < ($1.presentation?.priority ?? Self.rankingLimit) }
        if !ranked.isEmpty { return Array(ranked.prefix(Self.displayLimit)) }
        let firstFromEach = bySource.compactMap(\.first)
        return Array((firstFromEach + bySource.flatMap { $0.dropFirst() }).prefix(Self.displayLimit))
    }
}

public enum Experience {
    public static func label(_ mode: String) -> String {
        switch mode { case "developer": "Code"; case "work": "Work"; case "chat": "Chat"; default: mode.capitalized }
    }
    // packages/contracts/src/modes.ts — provider and experience are independent.
    public static func modes(for provider: String) -> [String] {
        guard !Provider.isRetired(provider) else { return [] }
        return ["cursor", "opencode", "antigravity", "pi"].contains(provider) ? ["developer"] : ["developer", "work", "chat"]
    }

    // Mirrors the backend's assistant mention modes and Code workspace requirement.
    public static func allowsMateMentions(_ mode: String?, isMateConversation: Bool, hasLocalWorkspace: Bool) -> Bool {
        !isMateConversation && (mode == "work" || mode == "developer" && hasLocalWorkspace)
    }
}

public struct ProjectCollection: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let icon: String?
    public let isArchived: Bool
}

public struct CodeProject: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let icon: String?
    public var defaultBranch: String? = nil
    public var sortOrder: Int? = nil
    public var isReplica: Bool? = nil
    public var remoteOrigin: String? = nil
    public var isArchived: Bool? = nil
}

public struct WorkspaceGitState: Codable, Equatable, Sendable {
    public let workspaceId: String
    public let branch: String?
    public let pathExists: Bool
}

public struct HomeTarget: Codable, Equatable, Sendable {
    public var workspaceID: String?
    public var collectionID: String?
    public init(workspaceID: String? = nil, collectionID: String? = nil) {
        self.workspaceID = workspaceID; self.collectionID = collectionID
    }
}

public struct ComposerSettings: Codable, Equatable, Sendable {
    public var model: String
    public var config: [String: JSONValue]
    public init(model: String = "", config: [String: JSONValue] = [:]) { self.model = model; self.config = config }

    public static let allowedKeys = Set(["effortLevel", "modelReasoningEffort", "thinkingMode", "ultracode", "permissionMode", "sandboxMode", "permissionProfile", "mode", "fastMode", "serviceTier", "goalMode", "planMode", "agent"])
    public static func permissionKey(_ provider: String) -> String {
        switch provider { case "codex": "sandboxMode"; case "cursor", "antigravity": "mode"; case "opencode": "agent"; default: "permissionMode" }
    }
    public static func defaults(provider: String, model: String, config: [String: JSONValue]) -> Self {
        let permission: String = switch provider {
        case "claude_code", "antigravity": "auto"; case "codex": "workspace-write"; case "cursor": "agent"; case "opencode": "build"
        case "pi": "full-access"
        default: "default"
        }
        var result = Self(model: model, config: [
            "effortLevel": .string(""), "modelReasoningEffort": .string(""),
            "thinkingMode": .bool(provider == "codex" && !(config["modelReasoningEffort"]?.string ?? "").isEmpty),
            "ultracode": .bool(false), "fastMode": .bool(false), "serviceTier": .string(""),
            "goalMode": .bool(false), "planMode": .bool(false), Self.permissionKey(provider): .string(permission),
        ])
        if provider == "codex" { result.config["permissionProfile"] = .string("") }
        result.config.merge(config.filter { allowedKeys.contains($0.key) }) { _, next in next }
        result.config["goalMode"] = .bool(false); result.config["planMode"] = .bool(false)
        return result
    }
    public func effort(provider: String) -> String {
        if provider == "claude_code", config["ultracode"]?.bool == true { return "ultracode" }
        return config[provider == "codex" ? "modelReasoningEffort" : "effortLevel"]?.string ?? ""
    }
    /// Display older incompatible settings without silently writing a repair.
    /// Explicit model selection saves the same compatible value below.
    public func effort(provider: String, model: ModelChoice?) -> String {
        let value = effort(provider: provider)
        guard provider == "claude_code", value == "ultracode", let model else { return value }
        let levels = model.supportedEffortLevels ?? []
        guard !EffortControlKind.supportsUltracode(provider: provider, levels: levels) else { return value }
        return EffortControlKind.ordered(levels).last ?? ""
    }
    public mutating func setEffort(_ value: String, provider: String) {
        config["thinkingMode"] = .bool(!value.isEmpty)
        if provider == "claude_code", value == "ultracode" { config["ultracode"] = .bool(true); return }
        config["ultracode"] = .bool(false)
        config[provider == "codex" ? "modelReasoningEffort" : "effortLevel"] = .string(value)
    }
    public func permission(provider: String) -> String {
        if provider == "codex", let profile = config["permissionProfile"]?.string, !profile.isEmpty { return "profile:" + profile }
        return config[Self.permissionKey(provider)]?.string ?? ""
    }
    public mutating func setPermission(_ value: String, provider: String) {
        if provider == "codex" {
            if value.hasPrefix("profile:") { config["permissionProfile"] = .string(String(value.dropFirst(8))); return }
            config["permissionProfile"] = .string("")
        }
        config[Self.permissionKey(provider)] = .string(value)
    }
    public mutating func select(_ model: ModelChoice, provider: String) {
        self.model = model.id
        let levels = model.supportedEffortLevels ?? []
        let current = effort(provider: provider)
        let compatible = effort(provider: provider, model: model)
        if provider == "pi" {
            if !current.isEmpty, !levels.contains(current) { setEffort("", provider: provider) }
        } else if compatible != current {
            let thinking = config["thinkingMode"]?.bool ?? true
            setEffort(compatible, provider: provider)
            // Claude models with no graded effort still have a Thinking switch.
            if levels.isEmpty { config["thinkingMode"] = .bool(thinking) }
        } else if !levels.isEmpty, !current.isEmpty, current != "ultracode", !levels.contains(current) {
            let ranked = ["minimal", "low", "medium", "high", "xhigh", "max"]
            let rank = ranked.firstIndex(of: current) ?? ranked.count
            let next = levels.min { abs((ranked.firstIndex(of: $0) ?? 0) - rank) < abs((ranked.firstIndex(of: $1) ?? 0) - rank) } ?? ""
            setEffort(next, provider: provider)
        }
        if provider == "codex", let storedTier = config["serviceTier"]?.string, !storedTier.isEmpty, storedTier != "default" {
            let tiers = (model.serviceTiers ?? []).map(\.id) + (model.supportsFastMode == true ? ["fast"] : [])
            let tier = storedTier == "priority" && tiers.contains("fast") ? "fast" : storedTier
            config["serviceTier"] = .string(tiers.contains(tier) ? tier : "default")
        }
    }
    public static func effortLabel(_ value: String, provider: String? = nil) -> String {
        switch value {
        case "": ["codex", "opencode", "pi"].contains(provider ?? "") ? "Default" : "Off"
        case "xhigh": "Extra High"
        default: value.capitalized
        }
    }
}

public struct ProviderSummary: Decodable, Sendable {
    public let id: String
    public let config: [String: JSONValue]?
}

public struct ModelServiceTier: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String?
    private enum CodingKeys: String, CodingKey { case id, name, description }
    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        description = try values.decodeWireIfPresent(String.self, forKey: .description)
    }
}

public struct ModelChoice: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let displayName: String
    public let description: String?
    public let isDefault: Bool?
    public let supportedEffortLevels: [String]?
    public let supportsFastMode: Bool?
    public let serviceTiers: [ModelServiceTier]?
    private enum CodingKeys: String, CodingKey {
        case id, displayName, description, isDefault, supportedEffortLevels, supportsFastMode, serviceTiers
    }
    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        displayName = try values.decode(String.self, forKey: .displayName)
        description = try values.decodeWireIfPresent(String.self, forKey: .description)
        isDefault = try values.decodeWireIfPresent(Bool.self, forKey: .isDefault)
        supportedEffortLevels = try values.decodeWireIfPresent([String].self, forKey: .supportedEffortLevels)
        supportsFastMode = try values.decodeWireIfPresent(Bool.self, forKey: .supportsFastMode)
        serviceTiers = try values.decodeWireIfPresent([ModelServiceTier].self, forKey: .serviceTiers)
    }
    public var name: String {
        displayName.lowercased().hasPrefix("gpt-") ? "GPT " + displayName.dropFirst(4).replacingOccurrences(of: "-", with: " ") : displayName
    }
    /// Compact composer label; catalogue identities and provider groups stay intact.
    public func label(for providerID: String) -> String {
        switch providerID {
        case "claude_code": claudeLabel
        case "opencode", "pi": OpenCodeModelDisplay.parts(displayName)?.name ?? name
        default: name
        }
    }

    // Older Claude catalogues put the version in the lead-in to the description.
    // Match desktop's model-display.ts and retain the catalogue name for taglines.
    private var claudeLabel: String {
        guard let description else { return name }
        let prefix = description.prefix(while: { $0 != "·" }).trimmingCharacters(in: .whitespacesAndNewlines)
        let contextSuffix = " with 1M context"
        guard description.contains("·") || prefix.hasSuffix(contextSuffix) else { return name }

        func withoutBrand(_ value: String) -> String {
            value.replacingOccurrences(of: #"^Claude\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
        }
        let catalogueName = withoutBrand(displayName).trimmingCharacters(in: .whitespacesAndNewlines)
        let describedName = withoutBrand(prefix)
        guard !catalogueName.isEmpty, describedName.lowercased().hasPrefix(catalogueName.lowercased()) else { return name }
        if let boundary = describedName.dropFirst(catalogueName.count).first,
           !boundary.isWhitespace, boundary != "(", boundary != "[" { return name }
        return prefix.hasSuffix(contextSuffix) ? String(prefix.dropLast(contextSuffix.count)) + " [1M]" : prefix
    }
}

/// Mirrors desktop's model-display.ts; presentation never replaces a catalogue id.
public enum OpenCodeModelDisplay {
    public struct Parts: Equatable, Sendable {
        public let provider: String
        public let name: String
    }
    public struct Group: Identifiable, Sendable {
        public var id: String { provider }
        public let provider: String
        public var models: [ModelChoice]
    }
    private static let providers = [
        "github-copilot": "GitHub Copilot", "copilot": "GitHub Copilot", "openai": "OpenAI",
        "anthropic": "Anthropic", "google": "Google", "opencode": "OpenCode", "openrouter": "OpenRouter",
        "groq": "Groq", "mistral": "Mistral", "xai": "xAI", "azure": "Azure",
        "amazon-bedrock": "Amazon Bedrock", "bedrock": "Amazon Bedrock", "claude-agent": "Claude",
    ]
    public static func parts(_ model: String) -> Parts? {
        guard let slash = model.firstIndex(of: "/"), slash > model.startIndex else { return nil }
        let slug = String(model[..<slash]).trimmingCharacters(in: .whitespacesAndNewlines)
        let name = String(model[model.index(after: slash)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !slug.isEmpty, !name.isEmpty else { return nil }
        let provider = providers[slug.lowercased()] ?? slug.split(separator: "-").map { word in
            word.count <= 2 ? word.uppercased() : String(word.prefix(1)).uppercased() + word.dropFirst()
        }.joined(separator: " ")
        return Parts(provider: provider, name: name)
    }
    public static func groups(_ models: [ModelChoice]) -> [Group] {
        var result: [Group] = [], indices: [String: Int] = [:]
        for model in models {
            let provider = parts(model.displayName)?.provider ?? "Other"
            if let index = indices[provider] { result[index].models.append(model) }
            else { indices[provider] = result.count; result.append(Group(provider: provider, models: [model])) }
        }
        return result
    }
}

public struct PermissionChoice: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let detail: String
    public var shortTitle: String? = nil
    public var disabledReason: String? = nil

    public static func shortTitle(for value: String, provider: String) -> String? {
        let mode = provider == "codex" ? CodexPermissions.builtinProfiles.first { "profile:" + $0.value == value }?.key ?? value : value
        if let choice = choices(provider: provider).first(where: { $0.id == mode }) { return choice.shortTitle ?? choice.title }
        if provider == "codex", value.hasPrefix("profile:"), value.count > 8 { return String(value.dropFirst(8)) }
        return nil
    }

    public static func choices(provider: String) -> [Self] {
        switch provider {
        case "claude_code": [
            Self(id: "default", title: "Ask permissions", detail: "Ask before changes", shortTitle: "Ask"),
            Self(id: "auto", title: "Auto", detail: "Claude decides when to ask"),
            Self(id: "acceptEdits", title: "Accept edits", detail: "Accept all edits"),
            Self(id: "plan", title: "Plan mode", detail: "Plan before changes", shortTitle: "Plan"),
            Self(id: "bypassPermissions", title: "Bypass permissions", detail: "Bypass all permissions", shortTitle: "Bypass"),
            Self(id: "dontAsk", title: "Don’t ask", detail: "Deny unapproved tools silently"),
        ]
        case "codex": [
            Self(id: "read-only", title: "Read Only", detail: "Read files without making changes"),
            Self(id: "workspace-write", title: "Auto", detail: "Edit files in this workspace"),
            Self(id: "danger-full-access", title: "Full Access", detail: "No restrictions"),
        ]
        case "cursor": [
            Self(id: "ask", title: "Ask", detail: "Ask before changes"),
            Self(id: "agent", title: "Agent", detail: "Autonomous agent mode"),
            Self(id: "plan", title: "Plan", detail: "Plan before executing"),
        ]
        case "antigravity": [
            Self(id: "default", title: "Ask permissions", detail: "Use Antigravity’s approval prompts", shortTitle: "Ask"),
            Self(id: "accept-edits", title: "Accept edits", detail: "Approve file edits in this workspace"),
            Self(id: "auto", title: "Auto", detail: "Approve edits and safe commands"),
            Self(id: "plan", title: "Plan", detail: "Plan before changing files"),
        ]
        case "pi": [
            Self(id: "default", title: "Ask permissions", detail: "Ask before commands and file changes", shortTitle: "Ask"),
            Self(id: "full-access", title: "Full Access", detail: "Run commands and change files without asking"),
        ]
        case "opencode": [
            Self(id: "build", title: "Build", detail: "Default coding agent"),
            Self(id: "plan", title: "Plan", detail: "Plan before changing files"),
        ]
        default: []
        }
    }
}

public struct CodexPermissions: Decodable, Sendable {
    // packages/contracts/src/codex-permissions.ts — aliases share presentation,
    // while the saved profile and sandbox values remain distinct.
    static let builtinProfiles = ["read-only": ":read-only", "workspace-write": ":workspace", "danger-full-access": ":danger-full-access"]
    public struct Profile: Decodable, Sendable { public let id: String; public let description: String?; public let allowed: Bool }
    public let profilesSupported: Bool
    public let profiles: [Profile]
    public let allowedSandboxModes: [String]?
    public let allowedApprovalPolicies: [String]?
    public let requiresNamedProfile: Bool
    public func choices(current: String) -> [PermissionChoice] {
        let builtins = Self.builtinProfiles
        var result = PermissionChoice.choices(provider: "codex").map { choice in
            let native = "profile:" + builtins[choice.id]!
            let profile = profiles.first { "profile:" + $0.id == native }
            let legacyBlocked = requiresNamedProfile || allowedSandboxModes.map { !$0.contains(choice.id) } == true
            let nativeAllowed = profilesSupported && profile?.allowed == true
            let useNative = profile != nil && (nativeAllowed && (current == native || legacyBlocked) || legacyBlocked && (current == native || requiresNamedProfile))
            let allowed = useNative ? profilesSupported && profile?.allowed == true : !legacyBlocked
            return PermissionChoice(id: useNative ? native : choice.id, title: choice.title, detail: useNative ? profile?.description ?? choice.detail : choice.detail,
                                    disabledReason: allowed ? nil : "Unavailable under your computer’s Codex policy.")
        }
        result += profiles.filter { !builtins.values.contains($0.id) }.map {
            PermissionChoice(id: "profile:" + $0.id, title: $0.id, detail: $0.description ?? "", disabledReason: profilesSupported && $0.allowed ? nil : "Unavailable under your computer’s Codex policy.")
        }
        return result
    }
}

public struct PromptAttachment: Encodable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public let name: String
    public let type: String
    public let mimeType: String
    public let data: String
    private enum CodingKeys: String, CodingKey { case name, type, mimeType, data }
    public init(name: String, type: String, mimeType: String, bytes: Data) {
        id = UUID(); self.name = name; self.type = type; self.mimeType = mimeType; data = bytes.base64EncodedString()
    }
}

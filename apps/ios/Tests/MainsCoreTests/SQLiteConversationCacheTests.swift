import Foundation
import SQLite3
import Testing
@testable import MainsCore

@Test @MainActor func homeCardsRestoreOfflineAndStayScopedToThePairing() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let descriptor = BackendDescriptor(backendId: "mac", name: "Mac", appVersion: "1", protocolVersion: 1,
                                       capabilities: ["mobileHomeCards"], serverTime: "")
    let endpoint = try #require(URL(string: "https://mac.example"))
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = PairedBackend(descriptor: descriptor, endpoints: [endpoint], deviceId: "phone", deviceToken: "test")
    let updatedAt = Date(timeIntervalSince1970: 100)
    var issues = (1...3).map { HomeCardSnapshot.SourceSnapshot.Item(id: "issue-\($0)", title: "Issue \($0)",
        summary: "In Progress", url: "https://linear.app/team/issue/TEAM-\($0)") }
    issues[0].summary = "Review permissions. <linear-image>{\"attrs\":{\"src\":\"https://uploads.linear.app/account/file · Todo"
    let messages = [
        HomeCardSnapshot.SourceSnapshot.Item(id: "invalid", title: "invalid", summary: "", url: "https://other.example/mail/"),
        HomeCardSnapshot.SourceSnapshot.Item(id: "thread", title: "What’s happening in Tokyo · Week of November 30",
            summary: "What's happening in Tokyo Week of November 30 Tokyo starts December with clear skies.",
            url: "https://mail.google.com/mail/u/0/#inbox/thread"),
    ]
    let iconData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
    let icon = HomeCardImage(mime: "image/png", data: iconData, width: 1, height: 1)
    let snapshot = HomeCardSnapshot(linear: .init(updatedAt: updatedAt, cards: issues, pluginIcon: icon),
                                    gmail: .init(updatedAt: updatedAt, cards: messages))
    cache.saveOfflineValue(try JSONEncoder().encode(snapshot), key: HomeCardSnapshot.cacheKey, backendID: "mac", deviceID: "phone")

    let session = BackendSession(storage: storage)
    session.setOnline(false)
    session.setActive(true)
    await session.restore()
    #expect(session.connection == .offline)
    #expect(session.homeCards.map(\.id) == ["linear:issue-1", "gmail:thread", "linear:issue-2"])
    #expect(session.homeCards.map(\.summary) == ["Review permissions.", "Tokyo starts December with clear skies.", "In Progress"])
    #expect(session.homeCards.map(\.pluginIcon) == [Data(base64Encoded: iconData), nil, Data(base64Encoded: iconData)])

    let otherStorage = MemoryStorage()
    otherStorage.sqliteCache = cache
    otherStorage.pairing = PairedBackend(descriptor: descriptor, endpoints: [endpoint], deviceId: "other", deviceToken: "test")
    let other = BackendSession(storage: otherStorage)
    await other.restore()
    #expect(other.homeCards.isEmpty)

    try session.forget()
    #expect(session.homeCards.isEmpty)
    #expect(await cache.offlineValues(HomeCardSnapshot.cacheKey, prefix: false, backendID: "mac", deviceID: "phone").isEmpty)
}

@Test @MainActor func homeCardPushUpdatesTheCacheWithoutDroppingTheOtherSource() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = backend.pairing
    let transport = HomeCardsTransport(backend)
    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }

    transport.snapshot.linear = .init(updatedAt: .now, cards: [
        .init(id: "issue", title: "Issue", summary: "In Progress", url: "https://linear.app/team/issue/TEAM-1"),
    ])
    await session.restore()
    try await eventually { session.homeCards.map(\.source) == [.linear] }

    transport.snapshot = HomeCardSnapshot(gmail: .init(updatedAt: .now, cards: [
        .init(id: "thread", title: "Email", summary: "Snippet", url: "https://mail.google.com/mail/u/0/#inbox/thread"),
    ]))
    transport.onEvent?("backend:homeCardsChanged", .object([:]))
    try await eventually { session.homeCards.map(\.source) == [.linear, .gmail] }

    let offline = BackendSession(storage: storage)
    offline.setOnline(false)
    await offline.restore()
    #expect(offline.homeCards.map(\.id) == ["linear:issue", "gmail:thread"])
    transport.snapshot = HomeCardSnapshot(linear: .init(updatedAt: .now, cards: []))
    transport.onEvent?("backend:homeCardsChanged", .object([:]))
    try await eventually { session.homeCards.map(\.source) == [.gmail] }
}

@Test @MainActor func homeCardArtworkSurvivesOfflineLaunchAndUnchangedSourceRefresh() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let pairing = backend.pairing
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = pairing
    storage.grantConsent(backendID: pairing.descriptor.backendId, providerID: "codex")
    var preferences = HomeCardPreferences()
    preferences.model = "automatic"
    storage.saveHomeCardPreferences(preferences, pairing: pairing)
    let transport = HomeCardsTransport(backend)
    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }
    let image = HomeCardImage(mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6i0AAAAASUVORK5CYII=", width: 1, height: 1)
    var issue = HomeCardSnapshot.SourceSnapshot.Item(id: "issue", title: "Issue", summary: "New", url: "https://linear.app/team/issue/TEAM-1")
    issue.presentation = .init(title: "Check the issue", summary: "The issue is new. <linear-image>{}</linear-image>", action: "Plan", priority: 0,
                               artworkSubject: "a blue notebook", image: image, sourceLabel: nil)
    transport.snapshot.linear = .init(updatedAt: .now, cards: [issue])
    await session.restore()
    try await eventually { session.homeCards.first?.presentation?.image?.bytes == image.bytes && image.bytes != nil }

    issue.presentation = nil
    let refreshedAt = Date(timeIntervalSince1970: 1_800_000_000)
    transport.snapshot.linear = .init(updatedAt: refreshedAt, cards: [issue])
    transport.onEvent?("backend:homeCardsChanged", .object([:]))
    try await eventually { session.homeCards.first?.updatedAt == refreshedAt }
    let offline = BackendSession(storage: storage)
    await offline.restore()
    #expect(offline.homeCards.first?.presentation?.image?.bytes == image.bytes)
    #expect(offline.homeCards.first?.presentation?.title == "Check the issue")
    #expect(offline.homeCards.first?.presentation?.summary == "The issue is new.")
    #expect(session.homeCards.first?.presentation?.image?.bytes == image.bytes)

    let changed = HomeCardSnapshot.SourceSnapshot.Item(id: issue.id, title: issue.title, summary: "Closed", url: issue.url)
    transport.snapshot.linear = .init(updatedAt: .now, cards: [changed])
    transport.onEvent?("backend:homeCardsChanged", .object([:]))
    try await eventually { session.homeCards.first?.summary == "Closed" }
    #expect(session.homeCards.first?.presentation?.image == nil)
}

@Test func homeCardRankingUsesThreeGlobalSlotsAndKeepsEachSourcesOtherCards() {
    func card(_ rank: Int, url: String) -> HomeCardSnapshot.SourceSnapshot.Item {
        .init(id: "card-\(rank)", title: "Source item \(rank)", summary: "An actionable preview", url: url,
              presentation: .init(title: "Card \(rank)", summary: "Review the next step.", action: "Review",
                                  priority: rank, artworkSubject: nil, image: nil, sourceLabel: nil))
    }

    let update = HomeCardSnapshot(linear: .init(updatedAt: .now, cards: [4, 0, 2].map {
        card($0, url: "https://linear.app/team/issue/TEAM-\($0)")
    }), gmail: .init(updatedAt: .now, cards: [5, 3, 1].map {
        card($0, url: "https://mail.google.com/mail/u/0/#inbox/\($0)")
    }))
    var snapshot = HomeCardSnapshot()
    snapshot.apply(update)
    #expect(snapshot.displayCards.map(\.id) == ["linear:card-0", "gmail:card-1", "linear:card-2"])

    var preferences = HomeCardPreferences()
    preferences.sources = [.gmail]
    snapshot.restrict(preferences, keepPresentation: true)
    #expect(snapshot.displayCards.map(\.id) == ["gmail:card-1", "gmail:card-3", "gmail:card-5"])
    #expect(snapshot.displayCards.compactMap(\.presentation?.priority) == [1, 3, 5])
}

@Test @MainActor func managedHomeCardArtworkIsCachedAfterEachPush() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = backend.pairing
    let transport = HomeCardsTransport(backend, managed: true)
    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }
    let image = HomeCardImage(mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6i0AAAAASUVORK5CYII=", width: 1, height: 1)
    let imageBytes = try #require(image.bytes)
    transport.snapshot.linear = .init(updatedAt: .now, cards: (0..<2).map { rank in
        .init(id: "issue-\(rank)", title: "Issue \(rank)", summary: "New", url: "https://linear.app/team/issue/TEAM-\(rank)",
              presentation: .init(title: "Check issue \(rank)", summary: "Review it.", action: "Review", priority: rank,
                                  artworkSubject: "Notebook \(rank)", image: nil, sourceLabel: nil))
    })
    await session.restore()
    try await eventually { session.homeCards.count == 2 }
    #expect(session.homeCards.compactMap(\.presentation?.image).isEmpty)

    for index in 0..<2 {
        transport.snapshot.linear?.cards[index].presentation?.image = image
        transport.publishFeed()
        try await eventually { session.homeCards.compactMap(\.presentation?.image?.bytes).count == index + 1 }

        let offline = BackendSession(storage: storage)
        offline.setOnline(false)
        await offline.restore()
        #expect(offline.homeCards.count == 2)
        #expect(offline.homeCards.compactMap(\.presentation?.image?.bytes) == Array(repeating: imageBytes, count: index + 1))
    }
}

@Test @MainActor func managedHomeCardPluginSourcesRestoreWithoutAConnection() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = backend.pairing
    let transport = HomeCardsTransport(backend, managed: true)
    let source = "plugin-" + String(repeating: "a", count: 32)
    let version = String(repeating: "b", count: 64)
    transport.snapshot.pluginSources = [source: .init(updatedAt: .now, cards: [
        .init(id: "event-1", title: "Plan the week", summary: "Tomorrow", url: "https://calendar.google.com/calendar/event?eid=1",
              presentation: .init(title: "Plan the week", summary: "Tomorrow", action: "Review", priority: 8,
                                  artworkSubject: nil, image: nil, sourceLabel: nil), contentVersion: version),
    ], plugin: "google-calendar")]
    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }
    await session.restore()
    try await eventually { session.homeCards.first?.source.rawValue == source }

    let offline = BackendSession(storage: storage)
    offline.setOnline(false)
    await offline.restore()
    let card = try #require(offline.homeCards.first)
    #expect(card.completionKey?.source.rawValue == source)
    #expect(card.completionKey?.id == "event-1")
    #expect(card.presentation?.priority == 8)
    #expect(card.plugin == "google-calendar")
}

@Test @MainActor func homeCardOfflineCompletionSurvivesRestoreAndUsesItsOriginalCommandID() async throws {
    let storage = MemoryStorage()
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    storage.sqliteCache = cache
    let backend = try DemoBackend()
    let pairing = backend.pairing
    storage.pairing = pairing
    let snapshot = HomeCardSnapshot(linear: .init(updatedAt: .now, cards: [
        .init(id: "issue", title: "Review", summary: "Review the release", url: "https://linear.app/team/issue/TEAM-1",
              contentVersion: String(repeating: "a", count: 64))
    ]), managedRevision: "0", managedSourceLimit: 3)
    cache.saveOfflineValue(try JSONEncoder().encode(snapshot), key: HomeCardSnapshot.cacheKey,
                           backendID: pairing.descriptor.backendId, deviceID: pairing.deviceId)
    let offline = BackendSession(storage: storage)
    await offline.restore()
    let card = try #require(offline.homeCards.first)
    try offline.setHomeCardDone(card, done: true)
    #expect(offline.homeCards.isEmpty)
    let original = try #require(try storage.loadHomeCardChanges(pairing).first)

    let transport = HomeCardsTransport(backend, managed: true)
    transport.snapshot = snapshot
    let live = BackendSession(storage: storage, makeTransport: { _ in transport })
    await live.restore()
    #expect(live.homeCards.isEmpty)
    live.setActive(true)
    defer { live.setActive(false) }
    try await eventually { (try? storage.loadHomeCardChanges(pairing).isEmpty) == true }
    #expect(transport.commandIDs == [original.commandID])
    #expect(transport.feedReads == 1)
    #expect(live.homeCards.isEmpty)

    try live.setHomeCardDone(card, done: false)
    #expect(live.homeCards.first?.id == card.id)
    try await eventually { (try? storage.loadHomeCardChanges(pairing).isEmpty) == true }
    #expect(live.homeCards.first?.id == card.id)
    #expect(transport.commandIDs.count == 2)
}

@Test @MainActor func managedHomeCardSettingsShareVisibilityWithTheComputer() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = backend.pairing
    var oldPreferences = HomeCardPreferences()
    oldPreferences.enabled = false
    storage.saveHomeCardPreferences(oldPreferences, pairing: backend.pairing)
    let transport = HomeCardsTransport(backend, managed: true)
    transport.settings = .init(enabled: true, sources: [.linear], model: "test-model", language: "en",
                               timeZone: "Europe/Istanbul", revision: "settings-initial")
    transport.snapshot.linear = .init(updatedAt: .now, cards: [
        .init(id: "issue", title: "Review", summary: "Review release", url: "https://linear.app/team/issue/TEAM-1")
    ])
    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }
    await session.restore()
    try await eventually { session.homeCards.count == 1 }
    var settings = try await session.readHomeCardSettings()
    #expect(settings.timeZone == "Europe/Istanbul")
    settings.enabled = false
    settings.language = "tr"
    try await session.saveHomeCardSettings(settings)
    try await eventually { session.homeCardsEnabled == false }
    #expect(session.homeCards.isEmpty)
    #expect(transport.settings?.language == "tr")
    #expect(transport.settingsWrites.count == 1)
    #expect(transport.settingsWrites.first?.isEmpty == false)

    let offline = BackendSession(storage: storage)
    offline.setOnline(false)
    await offline.restore()
    #expect(offline.homeCardsEnabled == false)
    transport.settings?.enabled = true
    transport.publishFeed()
    try await eventually { session.homeCardsEnabled == true && session.homeCards.count == 1 }
}

@Test @MainActor func claudeHomeCardsKeepTheirSettingsAndOfflineCommandsInTheClaudeFeed() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let backend = try DemoBackend()
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = backend.pairing
    let transport = HomeCardsTransport(backend, managed: true)
    let settings = ManagedHomeCardSettings(enabled: true, sources: [.linear], model: "test-model", language: "en",
                                           timeZone: "Europe/Istanbul", revision: "initial")
    transport.settings = settings
    transport.claudeSettings = settings
    func source(_ title: String) -> HomeCardSnapshot.SourceSnapshot {
        .init(updatedAt: .now, cards: [.init(
            id: "shared", title: title, summary: "Review the release", url: "https://linear.app/team/issue/TEAM-1",
            contentVersion: String(repeating: "a", count: 64)
        )], plugin: "linear")
    }
    transport.snapshot.linear = source("Codex release")
    transport.claudeSnapshot.linear = source("Claude release")

    let session = BackendSession(storage: storage, makeTransport: { _ in transport })
    session.setActive(true)
    defer { session.setActive(false) }
    await session.restore()
    try await eventually { session.homeCardsEnabled(for: .claude) == true && session.homeCards.count == 1 }
    var claudeSettings = try await session.readHomeCardSettings(for: .claude)
    claudeSettings.language = "tr"
    try await session.saveHomeCardSettings(claudeSettings, for: .claude)
    #expect(transport.claudeSettings?.language == "tr")
    #expect(transport.settings?.language == "en")

    let claudeSpace = try #require(session.spaces.first { $0.providerId == "claude_code" })
    session.selectSpace(claudeSpace.id)
    let card = try #require(session.visibleHomeCards.first)
    #expect(card.title == "Claude release")
    #expect(card.plugin == "linear")
    #expect(card.pluginIcon == nil)
    session.setOnline(false)
    try session.setHomeCardDone(card, done: true, for: .claude)
    #expect(session.visibleHomeCards.isEmpty)
    #expect(session.homeCards.first?.title == "Codex release")
    let pending = try #require(try storage.loadHomeCardChanges(backend.pairing).first)
    let restored = try JSONDecoder().decode(HomeCardChange.self, from: JSONEncoder().encode(pending))
    #expect(restored.args.last?.string == "claude_code")

    let offline = BackendSession(storage: storage)
    offline.setOnline(false)
    await offline.restore()
    #expect(offline.homeCardsEnabled(for: .claude) == true)
    #expect(offline.visibleHomeCards.isEmpty)
    #expect(offline.homeCards.first?.title == "Codex release")

    session.setOnline(true)
    try await eventually { (try? storage.loadHomeCardChanges(backend.pairing).isEmpty) == true }
    #expect(transport.claudeCommandIDs == [pending.commandID])
    #expect(transport.commandIDs.isEmpty)
    #expect(session.visibleHomeCards.isEmpty)
    #expect(session.homeCards.first?.title == "Codex release")
}

@MainActor private final class HomeCardsTransport: BackendTransport {
    let base: DemoTransport
    var snapshot = HomeCardSnapshot()
    var onEvent: ((String, JSONValue) -> Void)?
    var onDisconnect: ((MainsError) -> Void)?
    let managed: Bool
    var feedReads = 0
    var commandIDs: [String] = []
    var completed = false
    var settings: ManagedHomeCardSettings?
    var settingsWrites: [String] = []
    var claudeSettings: ManagedHomeCardSettings?
    var claudeSnapshot = HomeCardSnapshot()
    var claudeCommandIDs: [String] = []
    private var claudeCompleted = false
    private var contentRevision = 0
    private var revision: String { String(contentRevision + commandIDs.count) }

    init(_ backend: DemoBackend, managed: Bool = false) { base = DemoTransport(backend: backend); self.managed = managed }
    func open(endpoint: URL, token: String) throws { try base.open(endpoint: endpoint, token: token) }
    func close() { base.close() }
    func publishFeed() {
        contentRevision += 1
        onEvent?("backend:homeCardsChanged", .object([:]))
    }
    func perform(_ channel: String, args: [JSONValue], commandId: String?, timeout: TimeInterval) async throws -> JSONValue {
        if args.last?.string == "claude_code", let settings = claudeSettings {
            switch channel {
            case "backend:getHomeCardSettings": return try .encode(settings)
            case "backend:setHomeCardSettings":
                guard let commandId, let request = args.first, request["revision"].string == settings.revision else {
                    throw MainsError.invalidReply
                }
                let changed = ManagedHomeCardSettings(enabled: settings.enabled, sources: settings.sources, model: settings.model,
                                                      language: request["language"].string, timeZone: settings.timeZone, revision: commandId)
                claudeSettings = changed
                onEvent?("backend:claudeHomeCardsChanged", .object(["settingsRevision": .string(commandId)]))
                return try .encode(changed)
            case "backend:homeCardFeed":
                let revision = settings.revision + ":" + String(claudeCommandIDs.count)
                if args.first?.string == revision { return .object(["revision": .string(revision)]) }
                var visible = claudeSnapshot
                if claudeCompleted { visible.linear?.cards = [] }
                return .object(["revision": .string(revision), "enabled": .bool(settings.enabled),
                                "snapshot": try .encode(visible)])
            case "backend:setHomeCardDone":
                if let commandId { claudeCommandIDs.append(commandId) }
                claudeCompleted = args.first?["done"].bool == true
                return .object(["done": .bool(claudeCompleted)])
            default: break
            }
        }
        if channel == "backend:mobileHomeCards" { return try .encode(snapshot) }
        if channel == "backend:getHomeCardSettings", let settings { return try .encode(settings) }
        if channel == "backend:setHomeCardSettings", let old = settings, let commandId,
           let requested = args.first, case .bool(let enabled) = requested["enabled"],
           requested["revision"].string == old.revision {
            settingsWrites.append(commandId)
            let changed = ManagedHomeCardSettings(enabled: enabled, sources: old.sources, model: requested["model"].string,
                                                   language: requested["language"].string, timeZone: old.timeZone, revision: commandId)
            settings = changed
            publishFeed()
            return try .encode(changed)
        }
        if channel == "backend:homeCardFeed" {
            feedReads += 1
            if args.first?.string == revision { return .object(["revision": .string(revision)]) }
            var visible = snapshot
            let plugins = visible.pluginSources
            visible.pluginSources = nil
            if completed || settings?.enabled == false { visible.linear?.cards = [] }
            var feed: [String: JSONValue] = ["revision": .string(revision), "snapshot": try .encode(visible)]
            if let settings { feed["enabled"] = .bool(settings.enabled) }
            if let plugins { feed["pluginSources"] = try .encode(plugins) }
            return .object(feed)
        }
        if channel == "backend:setHomeCardDone" {
            if let commandId { commandIDs.append(commandId) }
            completed = args.first?["done"].bool == true
            return .object(["done": .bool(completed)])
        }
        let value = try await base.perform(channel, args: args, commandId: commandId, timeout: timeout)
        guard channel == "backend:describe" else { return value }
        var descriptor = value.objectValue
        var capabilities = managed ? ["mobileHomeCards", "managedHomeCardFeed"] : ["mobileHomeCards"]
        if settings != nil { capabilities.append("managedHomeCardSettings") }
        if claudeSettings != nil { capabilities.append("managedClaudeHomeCards") }
        descriptor["capabilities"] = .array(value["capabilities"].array + capabilities.map(JSONValue.string))
        if managed { descriptor["homeCardRevision"] = .string(revision) }
        return .object(descriptor)
    }
}

@Test func sqliteCacheRestoresOnlyThePairedDeviceAndRecentHistory() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [])
    #expect(await cache.loadSnapshot(backendID: "mac", deviceID: "phone") == nil)
    for runID in (1...20).map(String.init) + ["1", "21"] {
        cache.save(snapshot, deviceID: "phone", history: .replace(runID: runID, page: try historyPage(runID)))
    }
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "2") == nil)

    let reopened = SQLiteConversationCache(directory: directory)
    #expect(await reopened.loadSnapshot(backendID: "mac", deviceID: "phone")?.backendID == "mac")
    #expect(await reopened.loadSnapshot(backendID: "mac", deviceID: "other") == nil)
    #expect(await reopened.loadHistory(backendID: "mac", deviceID: "other", runID: "1") == nil)
    #expect(await reopened.loadHistory(backendID: "other", deviceID: "phone", runID: "1") == nil)
    for runID in ["1", "3", "20", "21"] {
        let expected = try historyPage(runID)
        #expect(await reopened.loadHistory(backendID: "mac", deviceID: "phone", runID: runID) == expected)
    }

    cache.save(snapshot, deviceID: "phone", history: .remove(runID: "1"))
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "1") == nil)
    let retained = try historyPage("21")
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "21") == retained)
    let matches = await reopened.searchSavedMessages("ornek", backendID: "mac", deviceID: "phone")
    #expect(matches.count == 19)
    #expect(matches.first?.runID == "21")
    #expect(matches.first?.cursor.id == 34)
    #expect(matches.first?.snippet.contains("Örnek 💡") == true)
    #expect(await reopened.searchSavedMessages("ornek", backendID: "mac", deviceID: "other").isEmpty)
    try withDatabase(directory) { database in
        let messages = try scalar(database, "SELECT count(*) FROM run_artifacts WHERE content LIKE 'Örnek %'")
        let artifacts = try scalar(database, "SELECT count(*) FROM run_artifacts")
        let tools = try scalar(database, "SELECT count(*) FROM tool_calls WHERE tool_name = 'Read' AND status = 'completed'")
        let turns = try scalar(database, "SELECT count(*) FROM run_turns WHERE turn_index = 2")
        #expect(messages == 19)
        #expect(artifacts == 38)
        #expect(tools == 19)
        #expect(turns == 19)
    }
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "a", page: try historyPage("a")))
    cache.removeAll()
    #expect(await reopened.loadSnapshot(backendID: "mac", deviceID: "phone") == nil)
    #expect(await reopened.loadHistory(backendID: "mac", deviceID: "phone", runID: "a") == nil)
}

@Test func sqliteHistoryReplacementKeepsThePreviousPageIfTheTransactionFails() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [])
    let first = try historyPage("run")
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "run", page: first))
    let latest = HistoryPage(artifacts: [try #require(first.artifacts.last)], toolCalls: [], turns: [],
                             start: nil, end: nil, last: nil, hasOlder: false, hasNewer: false)
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "run", page: latest))
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "run") == latest)

    let duplicate = HistoryPage(artifacts: first.artifacts + first.artifacts, toolCalls: first.toolCalls, turns: first.turns,
                                start: first.start, end: first.end, last: first.last, hasOlder: true, hasNewer: true)
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "run", page: duplicate))
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "run") == latest)
}

@Test func sqliteRebuildsAnObsoleteSchemaWithoutRestoringItsCache() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [], selectedSpaceID: "codex")
    let payload = try Wire.encoder().encode(snapshot).map { String(format: "%02x", $0) }.joined()
    try withDatabase(directory) { database in
        try #require(sqlite3_exec(database, """
            CREATE TABLE metadata (id INTEGER PRIMARY KEY, backend_id TEXT, device_id TEXT, payload BLOB);
            INSERT INTO metadata VALUES (1, 'mac', 'phone', x'\(payload)');
            CREATE TABLE history_pages (backend_id TEXT, device_id TEXT, run_id TEXT, payload BLOB);
            INSERT INTO history_pages VALUES ('mac', 'phone', 'run', x'7b7d');
            PRAGMA user_version = 1;
            """, nil, nil, nil) == SQLITE_OK)
    }

    #expect(await cache.loadSnapshot(backendID: "mac", deviceID: "phone") == nil)
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "run") == nil)
    let page = try historyPage("run")
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "run", page: page))
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "run") == page)
}

@Test func sqliteHistoryReclaimsDiskSpaceUnderTheByteBudget() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [])
    let content = String(repeating: "x", count: 5_100)
    for index in 1...15 {
        let runID = "heavy-\(index)"
        let page = HistoryPage(artifacts: (1...400).map {
            Artifact(id: $0, runId: runID, kind: "report", content: content, metadata: nil, createdAt: .now)
        }, toolCalls: [], turns: [], start: nil, end: nil, last: nil, hasOlder: true, hasNewer: false)
        cache.save(snapshot, deviceID: "phone", history: .replace(runID: runID, page: page))
    }
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "heavy-15")?.artifacts.count == 400)
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "heavy-1") == nil)
    let file = directory.appendingPathComponent("conversations.sqlite")
    let size = try #require(file.resourceValues(forKeys: [.fileSizeKey]).fileSize)
    #expect(size <= 32 * 1024 * 1024)
}

@Test func sqliteCoalescesPendingLargePagesByRunAndPairing() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let queue = DispatchQueue(label: "mains.tests.pending-writes")
    let cache = SQLiteConversationCache(directory: directory, queue: queue)
    defer { cache.removeAll() }
    var snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [])
    let removed = try historyPage("removed")
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "removed", page: removed))
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "removed") == removed)
    try withDatabase(directory) { database in
        try #require(sqlite3_exec(database, """
            CREATE TABLE history_writes (device_id TEXT, run_id TEXT);
            CREATE TRIGGER count_history_writes AFTER INSERT ON history_pages BEGIN
                INSERT INTO history_writes VALUES (NEW.device_id, NEW.run_id);
            END;
            """, nil, nil, nil) == SQLITE_OK)
    }

    let content = String(repeating: "x", count: 5_000)
    let artifacts = (1...399).map {
        Artifact(id: $0, runId: "large", kind: "report", content: content, metadata: nil, createdAt: .now)
    }
    func page(_ revision: Int) -> HistoryPage {
        let last = Artifact(id: 400, runId: "large", kind: "report", content: "Revision \(revision)", metadata: nil, createdAt: .now)
        return HistoryPage(artifacts: artifacts + [last], toolCalls: [], turns: [], start: nil, end: nil, last: nil, hasOlder: true, hasNewer: false)
    }
    queue.suspend()
    cache.save(snapshot, deviceID: "other", history: .replace(runID: "large", page: page(0)))
    cache.save(snapshot, deviceID: "phone", history: .replace(runID: "removed", page: removed))
    cache.save(snapshot, deviceID: "phone", history: .remove(runID: "removed"))
    for revision in 1...100 {
        snapshot.lastSyncedAt = Date(timeIntervalSince1970: Double(revision))
        cache.save(snapshot, deviceID: "phone", history: .replace(runID: "large", page: page(revision)))
    }
    cache.save(snapshot, deviceID: "phone", history: nil)
    queue.resume()

    let latest = try #require(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "large"))
    #expect(latest.artifacts.count == 400)
    #expect(latest.artifacts.last?.content == "Revision 100")
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "other", runID: "large")?.artifacts.last?.content == "Revision 0")
    #expect(await cache.loadHistory(backendID: "mac", deviceID: "phone", runID: "removed") == nil)
    #expect(await cache.loadSnapshot(backendID: "mac", deviceID: "phone")?.lastSyncedAt == snapshot.lastSyncedAt)
    try withDatabase(directory) { database in
        let allWrites = try scalar(database, "SELECT count(*) FROM history_writes")
        let phoneWrites = try scalar(database, "SELECT count(*) FROM history_writes WHERE device_id = 'phone' AND run_id = 'large'")
        #expect(allWrites == 2)
        #expect(phoneWrites == 1)
    }
}

@Test @MainActor func sqliteLargeStartupRestoreSuspendsWithoutBlockingTheMainActor() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let queue = DispatchQueue(label: "mains.tests.startup-read")
    let cache = SQLiteConversationCache(directory: directory, queue: queue)
    defer { cache.removeAll() }
    let descriptor = BackendDescriptor(backendId: "mac", name: "Mac", appVersion: "1", protocolVersion: 1,
                                       capabilities: [], serverTime: "")
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    storage.pairing = PairedBackend(descriptor: descriptor, endpoints: [URL(string: "https://mac.example")!], deviceId: "phone", deviceToken: "test")
    let title = String(repeating: "a", count: 73_000)
    let runs = (1...100).map {
        Conversation(id: "run-\($0)", accountId: "account", providerId: "codex", mode: "chat", spaceId: nil,
                     title: title, status: "succeeded", model: nil, isArchived: false, isReplica: false,
                     lastError: nil, createdAt: .now, updatedAt: .now)
    }
    cache.save(CachedSnapshot(backendID: "mac", conversations: runs, spaces: [], workspaces: []), deviceID: "phone", history: nil)
    #expect(await cache.loadSnapshot(backendID: "mac", deviceID: "phone")?.conversations.count == 100)

    let release = DispatchSemaphore(value: 0)
    queue.async { _ = release.wait(timeout: .now() + 5) }
    let session = BackendSession(storage: storage)
    session.setActive(true)
    session.setOnline(false)
    let restore = Task { await session.restore() }
    do {
        defer { release.signal() }
        try await eventually({ session.pairing != nil }, seconds: 2)
        #expect(session.conversations.isEmpty)
        #expect(session.connection == .offline)
    }
    await restore.value
    #expect(session.conversations.count == 100)
    #expect(session.conversations.last?.title == title)
    #expect(session.connection == .offline)
}

@Test func sqliteKeepsOfflineMetadataAndOriginalFilesWithIndependentLimits() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let large = Data(repeating: 1, count: 1_600_000)
    let current = Data(repeating: 2, count: 600_000)
    cache.saveOfflineValue(large, key: "atlas:page:one", backendID: "mac", deviceID: "phone")
    cache.saveOfflineValue(current, key: "atlas:page:two", backendID: "mac", deviceID: "phone")
    #expect(await cache.offlineValues("atlas:", prefix: true, backendID: "mac", deviceID: "phone") == [current])
    #expect(await cache.offlineValues("atlas:", prefix: true, backendID: "mac", deviceID: "other").isEmpty)

    let original = Data("Original file contents".utf8)
    let source = directory.appendingPathComponent("source.pdf")
    try original.write(to: source)
    let file = OfflineFile(key: .output(runID: "run", artifactID: 1), name: "Report.pdf",
                           previewType: "pdf", version: "v1", byteSize: original.count)
    try await cache.saveOfflineFile(file, copying: source, backendID: "mac", deviceID: "phone")
    try FileManager.default.removeItem(at: source)
    let reopened = SQLiteConversationCache(directory: directory)
    let copy = try #require(await reopened.offlineFileURL(file, backendID: "mac", deviceID: "phone"))
    let restored = try Data(contentsOf: copy)
    #expect(restored == original)
    #expect(await reopened.offlineFiles(backendID: "mac", deviceID: "other").isEmpty)
    #expect(await reopened.offlineFiles(backendID: "mac", deviceID: "phone").map(\.key) == [file.key])
    try await reopened.removeOfflineFile(file, backendID: "mac", deviceID: "phone")
    #expect(!FileManager.default.fileExists(atPath: copy.path))
    #expect(await reopened.offlineFiles(backendID: "mac", deviceID: "phone").isEmpty)
}

@Test @MainActor func sqliteOfflineSearchOpensTheMatchingMessageWithoutATransport() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    let storage = MemoryStorage()
    storage.sqliteCache = cache
    let descriptor = BackendDescriptor(backendId: "mac", name: "Mac", appVersion: "1", protocolVersion: 1,
                                       capabilities: [], serverTime: "2026-11-10T10:00:00Z")
    storage.pairing = PairedBackend(descriptor: descriptor, endpoints: [URL(string: "https://mac.example")!], deviceId: "phone", deviceToken: "test")
    let run = try Wire.decoder().decode(Conversation.self, from: Data(#"{"id":"run","accountId":"account","providerId":"codex","mode":"chat","title":"Saved chat","status":"succeeded","isArchived":false,"createdAt":1000,"updatedAt":2000}"#.utf8))
    cache.save(CachedSnapshot(backendID: "mac", conversations: [run], spaces: [], workspaces: []),
               deviceID: "phone", history: .replace(runID: run.id, page: try historyPage(run.id)))
    let session = BackendSession(storage: storage)
    session.setOnline(false)
    await session.restore()
    session.setActive(true)
    #expect(session.connection == .offline)
    let results = await session.searchSavedConversations("ornek")
    let result = try #require(results.first)
    #expect(result.title == "Saved chat")
    let cursor = try #require(result.messageCursor)
    await session.selectConversation(result.runId, around: cursor)
    #expect(session.transcript.rows.contains { $0.text == "Örnek 💡 run" })
    #expect(session.connection == .offline)
}

@Test func sqliteCacheRebuildsACorruptDisposableDatabase() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let cache = SQLiteConversationCache(directory: directory)
    defer { cache.removeAll() }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try Data("not a database".utf8).write(to: directory.appendingPathComponent("conversations.sqlite"))

    let snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [], workspaces: [])
    cache.save(snapshot, deviceID: "phone", history: nil)
    #expect(await cache.loadSnapshot(backendID: "mac", deviceID: "phone")?.backendID == "mac")
}

private func historyPage(_ runID: String) throws -> HistoryPage {
    let date = Date(timeIntervalSinceReferenceDate: 50.75)
    let artifacts = [
        Artifact(id: 34, runId: runID, kind: "report", content: "Örnek 💡 \(runID)", metadata: .object(["streamId": .string("stream")]),
                 createdAt: date, path: "output", contentHash: "hash"),
        Artifact(id: 12, runId: runID, kind: "prompt", content: "", metadata: nil, createdAt: date),
    ]
    let tool = try JSONDecoder().decode(ToolCall.self, from: Data(#"{"id":15,"toolName":"Read","status":"completed","createdAt":50.75,"output":{"preview":true}}"#.utf8))
    let turn = try JSONDecoder().decode(RunTurn.self, from: Data(#"{"id":6,"status":"completed","turnIndex":2,"createdAt":50.75}"#.utf8))
    let cursor = HistoryCursor(timestamp: 1000, source: "artifact", id: 12)
    return HistoryPage(artifacts: artifacts, toolCalls: [tool], turns: [turn], start: cursor, end: nil, last: cursor,
                       hasOlder: true, hasNewer: false, activity: HistoryActivityRange(start: cursor, end: cursor.exclusiveEnd, omittedCount: 3))
}

private func withDatabase(_ directory: URL, _ body: (OpaquePointer) throws -> Void) throws {
    var connection: OpaquePointer?
    defer { sqlite3_close(connection) }
    try #require(sqlite3_open(directory.appendingPathComponent("conversations.sqlite").path, &connection) == SQLITE_OK)
    try body(#require(connection))
}

private func scalar(_ database: OpaquePointer, _ sql: String) throws -> Int32 {
    var statement: OpaquePointer?
    defer { sqlite3_finalize(statement) }
    try #require(sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK)
    try #require(sqlite3_step(statement) == SQLITE_ROW)
    return sqlite3_column_int(statement, 0)
}

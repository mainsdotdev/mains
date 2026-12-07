import Foundation
import Testing
@testable import MainsCore

@MainActor
final class MemoryStorage: SessionStorage {
    var demoEnabled = false
    func setDemoEnabled(_ enabled: Bool) { demoEnabled = enabled }
    var pairing: PairedBackend?
    var snapshot: CachedSnapshot?
    var sqliteCache: SQLiteConversationCache?
    private var histories: [String: HistoryPage] = [:]
    var consents: Set<String> = []
    var draftTexts: [TextDraftKey: String] = [:]
    private var spaceModes: [String: [String: String]] = [:]
    func loadSpaceModes(backendID: String) -> [String: String] { spaceModes[backendID] ?? [:] }
    func saveSpaceModes(_ modes: [String: String], backendID: String) { spaceModes[backendID] = modes }
    private var homeCardSettings: [String: HomeCardPreferences] = [:]
    private var pendingHomeCardChanges: [String: [HomeCardChange]] = [:]
    func loadHomeCardPreferences(_ pairing: PairedBackend) -> HomeCardPreferences {
        homeCardSettings[pairing.deviceId] ?? HomeCardPreferences()
    }
    func saveHomeCardPreferences(_ preferences: HomeCardPreferences?, pairing: PairedBackend) {
        homeCardSettings[pairing.deviceId] = preferences
    }
    func loadHomeCardChanges(_ pairing: PairedBackend) throws -> [HomeCardChange] {
        pendingHomeCardChanges[pairing.deviceId] ?? []
    }
    func saveHomeCardChanges(_ changes: [HomeCardChange], pairing: PairedBackend) throws {
        pendingHomeCardChanges[pairing.deviceId] = changes
    }
    func loadDraftText(_ key: TextDraftKey) throws -> String? { draftTexts[key] }
    func saveDraftText(_ text: String, for key: TextDraftKey) throws { draftTexts[key] = text.isEmpty ? nil : text }
    func removeDraftTexts(backendID: String, deviceID: String) throws { draftTexts = draftTexts.filter { $0.key.backendID != backendID || $0.key.deviceID != deviceID } }
    func loadPairing() throws -> PairedBackend? { pairing }
    func savePairing(_ pairing: PairedBackend) throws { self.pairing = pairing }
    func removePairing() throws { pairing = nil; consents = [] }
    func loadSnapshot(backendID: String, deviceID: String) async -> CachedSnapshot? {
        if let sqliteCache { return await sqliteCache.loadSnapshot(backendID: backendID, deviceID: deviceID) }
        return snapshot
    }
    func loadHistory(backendID: String, deviceID: String, runID: String) async -> HistoryPage? {
        if let sqliteCache { return await sqliteCache.loadHistory(backendID: backendID, deviceID: deviceID, runID: runID) }
        return histories[runID]
    }
    func searchSavedMessages(_ query: String, backendID: String, deviceID: String) async -> [SavedMessageMatch] {
        await sqliteCache?.searchSavedMessages(query, backendID: backendID, deviceID: deviceID) ?? []
    }
    func offlineValues(_ key: String, prefix: Bool, backendID: String, deviceID: String) async -> [Data] {
        await sqliteCache?.offlineValues(key, prefix: prefix, backendID: backendID, deviceID: deviceID) ?? []
    }
    func saveOfflineValue(_ data: Data, key: String, backendID: String, deviceID: String) {
        sqliteCache?.saveOfflineValue(data, key: key, backendID: backendID, deviceID: deviceID)
    }
    func saveSnapshot(_ snapshot: CachedSnapshot, deviceID: String, history: CachedHistoryChange?) {
        self.snapshot = snapshot
        switch history {
        case .replace(let runID, let page): histories[runID] = page
        case .remove(let runID): histories[runID] = nil
        case nil: break
        }
    }
    func removeSnapshot() { snapshot = nil; histories = [:]; sqliteCache?.removeAll() }
    private func consentKey(_ backendID: String, _ providerID: String, _ scope: AIDataConsentScope) -> String {
        let identity = scope == .messages ? [backendID, providerID] : [backendID, providerID, scope.rawValue]
        return (try! JSONEncoder().encode(identity)).base64EncodedString()
    }
    func hasConsent(backendID: String, providerID: String, scope: AIDataConsentScope = .messages) -> Bool {
        consents.contains(consentKey(backendID, providerID, scope))
    }
    func grantConsent(backendID: String, providerID: String, scope: AIDataConsentScope = .messages) {
        consents.insert(consentKey(backendID, providerID, scope))
    }
    func revokeConsent(backendID: String, providerID: String, scope: AIDataConsentScope) {
        consents.remove(consentKey(backendID, providerID, scope))
    }
    func revokeAllConsents(backendID: String) {
        consents = consents.filter { key in
            let tuple = try! JSONDecoder().decode([String].self, from: Data(base64Encoded: key)!)
            return tuple.first != backendID
        }
    }
}

@MainActor
func eventually(_ condition: () -> Bool, seconds: Int = 10) async throws {
    let deadline = ContinuousClock.now + .seconds(seconds)
    while !condition() && ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(25)) }
    #expect(condition())
    if !condition() { throw MainsError.timeout }
}

@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"] != nil))
struct SessionIntegrationTests {
    @Test @MainActor func pairedClientAdvertisesAntigravitySupport() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore()
        session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test-antigravity&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        let space = try #require(session.spaces.first { $0.providerId == "antigravity" })
        #expect(space.name == "Antigravity" && space.mode == "developer" && space.icon == "icon:gemini")
    }

    @Test @MainActor func largeSyncLoadsFullWindowOverWebSocket() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore()
        session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test-large-sync&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        #expect(session.conversations.count == 100)
        await session.selectConversation("fixture-run")
        let page = try #require(session.transcript.page)
        #expect(page.artifacts.count == 400)
        #expect(page.artifacts.last?.content == "Last large sync report")
        #expect(session.isConnected)
    }

    @Test @MainActor func desktopQueueAppearsAndRemovesWithoutBecomingPhoneOwnedWork() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        await session.selectConversation("fixture-run")
        func publish(_ revision: Int, messages: [[String: Any]]) async throws {
            var request = URLRequest(url: URL(string: endpoint + "/test/queue")!)
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["runId": "fixture-run", "producerId": "desktop", "revision": revision, "messages": messages])
            let (_, response) = try await URLSession.shared.data(for: request)
            #expect((response as? HTTPURLResponse)?.statusCode == 200)
        }
        let pending: [[String: Any]] = [["id": "desktop-message", "text": "Queued from my computer", "attachmentNames": ["notes.pdf"], "status": "queued"]]
        try await publish(1, messages: pending)
        try await eventually { session.remoteQueues.first?.messages.first?.text == "Queued from my computer" }
        #expect(session.remoteQueues.first?.messages.first?.attachmentNames == ["notes.pdf"])
        #expect(session.messageQueue(for: "fixture-run").messages.isEmpty)
        #expect(!session.transcript.rows.contains { $0.text == "Queued from my computer" })
        session.leaveConversation("fixture-run")
        #expect(session.remoteQueues.isEmpty)
        await session.selectConversation("fixture-run")
        try await eventually { session.remoteQueues.first?.messages.count == 1 }
        try await publish(2, messages: [])
        try await eventually { session.remoteQueues.isEmpty }
        try await publish(1, messages: pending) // A delayed desktop snapshot cannot resurrect a removed row.
        let (data, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let calls = try JSONDecoder().decode([JSONValue].self, from: data)
        #expect(!calls.contains { ["runs:continue", "runs:steer", "runs:publishQueue"].contains($0["channel"].string ?? "") })
        #expect(session.remoteQueues.isEmpty)
    }

    @Test @MainActor func queueUsesFIFOContinuesAndChecksUnknownSteerOverTheDeviceProtocol() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        await session.selectConversation("fixture-run")
        _ = try await session.send("Begin queue test", runID: "fixture-run")
        try await eventually { session.pendingMessage == nil }
        let queue = session.messageQueue(for: "fixture-run"), draft = session.draft(for: "fixture-run")
        draft.text = "First queued text"; try session.submitQueuedDraft("fixture-run")
        let file = PromptAttachment(name: "only.pdf", type: "document", mimeType: "application/pdf", bytes: Data("%PDF-test".utf8))
        draft.attachments = [file]; try session.submitQueuedDraft("fixture-run")
        let ids = queue.messages.map(\.id)
        queue.reorder(Array(ids.reversed()))
        session.leaveConversation("fixture-run")
        try await eventually { queue.messages.isEmpty }
        await session.selectConversation("fixture-run")
        try await eventually { session.conversations.first { $0.id == "fixture-run" }?.canSteer == true }
        draft.text = "Unconfirmed accepted steer"; try session.submitQueuedDraft("fixture-run")
        await session.steerQueuedMessage("fixture-run", id: try #require(queue.messages.last?.id))
        try await eventually { queue.hasUnknown }
        let unknownID = try #require(queue.messages.first?.id)
        await session.resumeMessageQueue("fixture-run")
        #expect(queue.messages.isEmpty && session.pendingMessage == nil)
        let (data, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let calls = try JSONDecoder().decode([JSONValue].self, from: data)
        let queued = calls.filter { $0["channel"].string == "runs:continue" && $0["args"].array[0]["clientUserMessageId"].string != nil }
        #expect(queued.map { $0["args"].array[0]["clientUserMessageId"].string } == Array(ids.reversed()))
        #expect(queued.first?["args"].array[0]["attachments"].array == [try .encode(file)])
        let check = try #require(calls.last { $0["channel"].string == "runs:inputStatus" })
        #expect(check["commandId"].string?.isEmpty == false && check["args"].array[0]["clientUserMessageId"].string == unknownID)
        #expect(calls.filter { $0["channel"].string == "runs:steer" }.count == 1)
    }

    @Test @MainActor func steerUsesOriginalReceiptsAndKeepsAnEndedTurnMessageForManualContinuation() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        await session.selectConversation("fixture-run")
        _ = try await session.send("Take your time", runID: "fixture-run")
        try await eventually { session.pendingMessage == nil && session.conversations.first?.canSteer == true }
        session.revokeConsent(providerID: "codex", backendID: "ios-fixture")
        await #expect(throws: MainsError.self) { try await session.send("No consent", runID: "fixture-run", steering: true) }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        let scope = session.contextScope(providerID: "codex")
        let skill = ContextSkill(name: "fixture-review", displayName: "Fixture review")
        let file = PromptAttachment(name: "context.txt", type: "document", mimeType: "text/plain", bytes: Data("Context".utf8))
        _ = try await session.send("Use " + ContextMentions.mention(skill), runID: "fixture-run", attachments: [file], contextSkills: [skill], contextScope: scope, steering: true)
        try await eventually { session.pendingMessage == nil }

        await #expect(throws: MainsError.self) { try await session.send("Unconfirmed accepted steer", runID: "fixture-run", steering: true) }
        let original = try #require(session.pendingMessage)
        #expect(original.status == .uncertain && original.isSteering)
        await session.loadHistory(direction: "refresh")
        #expect(session.pendingMessage?.id == original.id && session.pendingMessage?.status == .uncertain)
        await #expect(throws: MainsError.self) { try await session.send("Must not resend", runID: "fixture-run", steering: true) }
        #expect(try await session.checkDelivery() == "fixture-run")
        try await eventually { session.pendingMessage == nil }
        _ = try await session.send("Reconnect steer once", runID: "fixture-run", steering: true)
        try await eventually { session.isConnected && session.pendingMessage == nil }
        let draft = session.draft(for: "fixture-run")
        draft.text = "Finish before steer"
        let submission = try #require(draft.begin(retainingContent: true))
        do {
            _ = try await session.send(submission.text, runID: "fixture-run", steering: true)
            Issue.record("An ended turn must reject steering.")
        } catch {
            #expect(error as? MainsError == .steerTurnEnded)
            draft.reject(submission, message: error.localizedDescription, uncertain: session.pendingMessage?.status == .uncertain)
        }
        #expect(draft.text == "Finish before steer" && session.pendingMessage == nil)
        await session.loadHistory(direction: "latest")

        let (data, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let calls = try JSONDecoder().decode([JSONValue].self, from: data)
        let steers = calls.filter { $0["channel"].string == "runs:steer" }
        let context = try #require(steers.first { $0["args"].array[0]["message"].string == "Use $fixture-review" })
        #expect(context["args"].array[0]["attachments"].array == [try .encode(file)])
        #expect(context["args"].array[0]["contextSkills"].array == [skill.wire])
        #expect(steers.allSatisfy { $0["args"].array[0]["conversationSettings"] == .null && $0["args"].array[0]["clientUserMessageId"].string?.isEmpty == false })
        for message in ["Unconfirmed accepted steer", "Reconnect steer once"] {
            let attempts = steers.filter { $0["args"].array[0]["message"].string == message }
            #expect(attempts.count == 2)
            #expect(Set(attempts.compactMap { $0["commandId"].string }).count == 1)
            #expect(attempts.allSatisfy { $0["args"] == attempts.first?["args"] })
            #expect(session.transcript.rows.filter { $0.kind == .prompt && $0.text == message }.count == 1)
        }
        #expect(!calls.contains { $0["args"].array.first?["message"].string == "No consent" || $0["args"].array.first?["message"].string == "Must not resend" })
        #expect(calls.filter { $0["channel"].string == "runs:continue" }.count == 1, "Only the explicitly started first message may continue a turn.")
    }

    @Test @MainActor func draftOwnershipAndStopFollowTheConversation() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        await session.selectConversation("fixture-run")
        let draft = session.draft(for: "fixture-run")
        draft.text = "A thought to keep"
        session.leaveConversation("fixture-run")
        await session.selectConversation("fixture-run")
        #expect(session.draft(for: "fixture-run") === draft)
        #expect(draft.text == "A thought to keep")
        _ = try await session.send("Take your time", runID: "fixture-run")
        try await eventually { session.conversations.first?.isActive == true && session.transcript.rows.contains(where: \.live) }
        session.setHistoryFollowing(false)
        let stop = Task { try await session.stop("fixture-run") }
        try await eventually { session.stoppingRunID == "fixture-run" }
        try await session.stop("fixture-run") // A second tap must not send a second abort.
        try await stop.value
        #expect(session.stoppingRunID == nil)
        #expect(session.conversations.first?.status == "canceled")
        #expect(draft.text == "A thought to keep")
        #expect(session.transcript.page?.hasNewer == true)
        await session.loadHistory(direction: "latest")
        #expect(!session.transcript.rows.contains { $0.live })
        let (data, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let requests = try JSONDecoder().decode([JSONValue].self, from: data)
        #expect(requests.filter { $0["channel"].string == "runs:abort" }.count == 1)
        #expect(requests.contains { $0["channel"].string == "runs:getHistory" && $0["args"].array.first?["end"] != .null })
        try session.forget()
        #expect(session.draft(for: "fixture-run") !== draft)
    }

    @Test @MainActor func pairStreamReconnectAndRestore() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        #expect(session.conversations.count == 1)
        #expect(session.spaces.count == 2)
        #expect(storage.pairing?.deviceToken == "fixture-device-token")
        #expect(storage.pairing?.pairedAt != nil)
        #expect(session.activeEndpoint?.absoluteString == endpoint)
        #expect(session.connectedDescriptor?.backendId == "ios-fixture")
        #expect(session.lastSyncedAt != nil)
        let syncedAt = try #require(session.lastSyncedAt)
        await session.refresh()
        #expect(try #require(session.lastSyncedAt) > syncedAt)
        #expect(storage.snapshot?.lastSyncedAt == session.lastSyncedAt)
        await session.selectConversation("fixture-run")
        #expect(session.transcript.rows.last?.text == "Hello from the computer.")
        await #expect(throws: MainsError.self) { try await session.send("No consent", runID: "fixture-run") }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        #expect(try await session.send("Hello from native iOS", runID: "fixture-run") == "fixture-run")
        try await eventually { session.transcript.rows.contains { $0.text == "Streaming a native reply…" && $0.live } }
        try await eventually { session.transcript.rows.contains { $0.text == "Native reply delivered." && !$0.live } }
        try await Task.sleep(for: .milliseconds(600))
        #expect(!session.transcript.rows.contains { $0.text == "STALE DELTA" })
        #expect(session.transcript.rows.filter { $0.text == "Native reply delivered." }.count == 1)
        #expect(session.pendingMessage == nil)

        session.revokeConsent(providerID: "codex", backendID: "ios-fixture")
        await #expect(throws: MainsError.server("Allow data sharing with OpenAI before sending.")) {
            try await session.send("Revoked permission must block sends", runID: "fixture-run")
        }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")

        let id = try await session.send("Reconnect once", runID: "fixture-run")
        #expect(id == "fixture-run")
        try await eventually { session.conversations.first?.isActive == false }
        let (observations, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let requests = try JSONDecoder().decode([JSONValue].self, from: observations)
        let attempts = requests.filter { $0["args"].array.first?["message"].string == "Reconnect once" }
        #expect(attempts.count == 2)
        #expect(Set(attempts.compactMap { $0["commandId"].string }).count == 1)

        session.setActive(false)
        #expect(session.connection == .suspended)
        session.setActive(true)
        try await eventually { session.isConnected }
        session.setOnline(false)
        #expect(session.connection == .offline)
        session.setOnline(true)
        try await eventually { session.isConnected }

        await #expect(throws: MainsError.self) { try await session.send("Code needs a workspace", spaceID: "fixture-code") }
        let createdID = try await session.send("Start a native conversation", spaceID: "fixture-space")
        #expect(createdID != "fixture-run")
        await session.selectConversation(createdID)
        try await eventually { session.transcript.rows.contains { $0.text == "Native reply delivered." } }
        #expect(session.conversations.count == 2)
        await session.selectConversation("fixture-run")

        await #expect(throws: MainsError.self) { try await session.send("Unknown outcome", runID: "fixture-run") }
        #expect(session.pendingMessage?.status == .uncertain)
        await #expect(throws: MainsError.server("Check the unconfirmed message before sending another.")) {
            try await session.send("Must not create a new identity", runID: "fixture-run")
        }
        await #expect(throws: MainsError.self) { try await session.checkDelivery() }
        #expect(session.pendingMessage?.status == .uncertain)

        let restored = BackendSession(storage: storage)
        await restored.restore()
        #expect(restored.conversations.count == 2)
        #expect(restored.connection == .suspended)
        #expect(restored.lastSyncedAt == session.lastSyncedAt)
        #expect(restored.pairing?.pairedAt == session.pairing?.pairedAt)
        await restored.selectConversation("fixture-run")
        #expect(!restored.transcript.rows.isEmpty)
        try session.forget()
        #expect(storage.pairing == nil)
        #expect(storage.snapshot == nil)
        #expect(session.conversations.isEmpty)
        #expect(session.connection == .idle)
        #expect(session.lastSyncedAt == nil && session.activeEndpoint == nil && session.connectedDescriptor == nil)
    }

    @Test @MainActor func transportTimeoutCancellationAndRefusal() async throws {
        let transport = WebSocketTransport()
        let endpoint = URL(string: ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!)!
        try transport.open(endpoint: endpoint, token: "fixture-device-token")
        defer { transport.close() }
        _ = try await transport.invoke("backend:describe")
        await #expect(throws: MainsError.timeout) { try await transport.invoke("test:never", timeout: 0.05) }
        await #expect(throws: MainsError.server("Explicit refusal")) { try await transport.invoke("test:refuse") }
        let job = Task { try await transport.invoke("test:never") }
        job.cancel()
        await #expect(throws: CancellationError.self) { try await job.value }
        // Cancelled and timed-out requests do not poison the next request.
        let response = try await transport.invoke("backend:describe")
        #expect(response["backendId"].string == "ios-fixture")
        transport.close()
        try transport.open(endpoint: endpoint, token: "revoked-token")
        await #expect(throws: MainsError.unauthorized) { try await transport.invoke("backend:describe") }
    }

    @Test @MainActor func authorizationRefusalSurvivesForegroundAndNetworkChanges() async throws {
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        let original = try await PairingClient().pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        let storage = MemoryStorage()
        storage.pairing = PairedBackend(descriptor: original.descriptor, endpoints: original.endpoints,
                                       deviceId: original.deviceId, deviceToken: "revoked-token")
        let session = BackendSession(storage: storage)
        await session.restore(); session.setActive(true)
        try await eventually { session.connection == .unauthorized }
        session.setActive(false); session.setActive(true)
        session.setOnline(false); session.setOnline(true); session.retry()
        #expect(session.connection == .unauthorized)
        session.setActive(false)
    }
}

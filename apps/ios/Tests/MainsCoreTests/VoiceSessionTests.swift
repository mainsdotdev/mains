import Foundation
import Testing
@testable import MainsCore

@MainActor private final class SessionVoiceMedia: RealtimeVoiceMedia {
    var onConnected: (() -> Void)?
    var onFailure: ((String) -> Void)?
    var onChannelOpen: (() -> Void)?
    var onLevels: ((Double, Double) -> Void)?
    var closed = false
    var sendLimit: Int?
    var sentEvents: [JSONValue] = []
    func offer() async throws -> String { "v=0\r\nfixture-offer" }
    func answer(_ sdp: String) async throws { onConnected?() }
    func send(_ event: JSONValue) throws -> Bool {
        if let sendLimit, sentEvents.count >= sendLimit { return false }
        sentEvents.append(event)
        return true
    }
    func setMuted(_ muted: Bool) {}
    func close() { closed = true }
}

@MainActor private final class SessionVoiceProbe {
    var runID = ""
    var calls: [(channel: String, args: [JSONValue], commandID: String?)] = []
    var unknownCreate = false
    var unknownStop = false
    var mateVoiceCapability: Bool?
    var supportsLocalMode = false
    var accountVoice: String?
    var creations = 0
    var receipts: [String: JSONValue] = [:]
    var transports: [SessionVoiceTransport] = []
}

@MainActor private final class SessionVoiceTransport: BackendTransport {
    let base: DemoTransport
    let probe: SessionVoiceProbe
    var onEvent: ((String, JSONValue) -> Void)? { get { base.onEvent } set { base.onEvent = newValue } }
    var onDisconnect: ((MainsError) -> Void)? { get { base.onDisconnect } set { base.onDisconnect = newValue } }
    init(_ backend: DemoBackend, _ probe: SessionVoiceProbe) { base = DemoTransport(backend: backend); self.probe = probe }
    func open(endpoint: URL, token: String) throws { try base.open(endpoint: endpoint, token: token) }
    func close() { base.close() }
    func perform(_ channel: String, args: [JSONValue], commandId: String?, timeout: TimeInterval) async throws -> JSONValue {
        probe.calls.append((channel, args, commandId))
        if let commandId, let result = probe.receipts[commandId] { return result }
        if channel == "runs:createRealtimeConversation" {
            probe.creations += 1
            var fields: [String: JSONValue] = ["runId": .string(probe.runID)]
            if let target = args.first?["assistantId"].string { fields["assistantId"] = .string(target) }
            let result: JSONValue = .object(fields)
            if let commandId { probe.receipts[commandId] = result }
            if probe.unknownCreate { probe.unknownCreate = false; throw MainsError.timeout }
            return result
        }
        if channel == "runs:startRealtime" {
            let payload = args[0]
            for type in ["started", "sdp"] {
                onEvent?("runs:realtimeEvent", .object(["runId": payload["runId"], "connectionId": payload["connectionId"],
                    "type": .string(type), "sdp": .string("v=0\r\nfixture-answer")]))
            }
            return .null
        }
        if channel == "runs:stopRealtime" {
            if probe.unknownStop { probe.unknownStop = false; throw MainsError.timeout }
            return .null
        }
        if channel == "providers:getRealtimeVoices", let accountVoice = probe.accountVoice {
            return .object([
                "voices": .array([.string("cove"), .string("maple")]),
                "defaultVoice": .string(accountVoice),
                "accountPreference": .object([
                    "selectedVoice": .string(accountVoice),
                    "voiceNames": .object(["cove": .string("Cove"), "maple": .string("Maple")])
                ])
            ])
        }
        if channel == "backend:describe" {
            var descriptor = try await base.perform(channel, args: args, commandId: commandId, timeout: timeout).objectValue
            var capabilities = descriptor["capabilities"]?.array ?? []
            if let supportsMateVoice = probe.mateVoiceCapability {
                capabilities.append(.string("assistants"))
                if supportsMateVoice { capabilities.append(.string("mateRealtimeConversation")) }
            }
            if probe.supportsLocalMode { capabilities.append(.string("realtimeConversationMode")) }
            descriptor["capabilities"] = .array(capabilities)
            return .object(descriptor)
        }
        return try await base.perform(channel, args: args, commandId: commandId, timeout: timeout)
    }
}

@Suite(.serialized) struct VoiceSessionTests {
    @MainActor private func setup(mateVoiceCapability: Bool? = nil, supportsLocalMode: Bool = false) async throws -> (BackendSession, DemoBackend, SessionVoiceProbe, SessionVoiceMedia) {
        let backend = try DemoBackend(), storage = MemoryStorage(), probe = SessionVoiceProbe(), media = SessionVoiceMedia()
        // A saved pairing uses the real session path, with an in-memory fixture
        // transport. No microphone, socket, provider or real credentials exist.
        storage.pairing = backend.pairing
        probe.mateVoiceCapability = mateVoiceCapability
        probe.supportsLocalMode = supportsLocalMode
        let session = BackendSession(storage: storage, makeTransport: { _ in
            let transport = SessionVoiceTransport(backend, probe); probe.transports.append(transport); return transport
        })
        session.voice.makeMedia = { media }
        await session.restore(); session.setActive(true)
        try await eventually { session.isConnected }
        probe.runID = try #require(session.conversations.first { $0.providerId == "codex" && !$0.isActive && !$0.isArchived && $0.isReplica != true }?.id)
        return (session, backend, probe, media)
    }

    @Test @MainActor func accountVoiceTakesPrecedenceOverTheOlderLocalChoice() async throws {
        let (session, backend, probe, _) = try await setup()
        defer { try? session.forget(); backend.shutdown() }
        await session.loadVoiceSettings()
        await session.selectRealtimeVoice("cove")
        #expect(session.selectedRealtimeVoice == "cove")
        let writes = probe.calls.filter { $0.channel == "providers:updateRunSettings" }.count

        probe.accountVoice = "maple"
        await session.loadVoiceSettings()
        #expect(session.selectedRealtimeVoice == "maple")
        #expect(session.realtimeVoices?.accountPreference?.voiceNames["maple"] == "Maple")
        #expect(probe.calls.filter { $0.channel == "providers:updateRunSettings" }.count == writes)
    }

    @Test @MainActor func typedTextUsesTheOwnedCallAndRetainsOnlyUnsentChunks() async throws {
        let (session, backend, probe, media) = try await setup()
        defer { try? session.forget(); backend.shutdown() }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        #expect(!session.hasConsent(providerID: "codex"))
        await session.selectConversation(probe.runID)
        await session.startVoice(runID: probe.runID)
        try await eventually { session.voice.phase == .connected }

        let prefix = String(repeating: "a", count: 499)
        let tail = "İstanbul 🌍"
        media.sendLimit = 1
        #expect(try session.sendVoiceText(prefix + tail, runID: probe.runID) == tail)
        #expect(media.sentEvents == RealtimeVoiceController.contextEvents(prefix, announce: false))
        #expect(throws: MainsError.self) { try session.sendVoiceText(tail, runID: probe.runID) }
        #expect(throws: MainsError.self) { try session.sendVoiceText(tail, runID: "other-chat") }

        media.sendLimit = nil
        #expect(try session.sendVoiceText(tail, runID: probe.runID).isEmpty)
        #expect(media.sentEvents == RealtimeVoiceController.contextEvents(prefix + tail, announce: false))
        #expect(session.voice.phase == .connected)
        #expect(!probe.calls.contains { $0.channel == "runs:continue" || $0.channel == "runs:stopRealtime" })
    }

    @Test(arguments: [true, false]) @MainActor func mateListVoiceRequiresHostSupportAndStartsInTheSelectedMate(supportsMateVoice: Bool) async throws {
        let (session, backend, probe, _) = try await setup(mateVoiceCapability: supportsMateVoice)
        defer { try? session.forget(); backend.shutdown() }
        let mate = try JSONValue.object(["id": .string("kitchen"), "name": .string("Kitchen Mate"), "description": .string(""),
            "avatar": .object(["shape": .string("terminal-amber"), "color": .string("amber")]), "providerId": .string("codex"),
            "model": .string("mate-model"), "needsSetup": .bool(false)]).decode(Mate.self)
        let space = try #require(session.spaces.first { $0.providerId == "codex" })
        session.selectSpace(space.id)
        #expect(session.voiceStartAvailability(mate: mate) == (supportsMateVoice ? .ready : .mateHostUpdateRequired))
        await session.startVoice(mate: mate)
        #expect(probe.creations == 0)
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        await session.startVoice(mate: mate)
        if supportsMateVoice {
            try await eventually { session.voice.phase == .connected }
            let create = try #require(probe.calls.first { $0.channel == "runs:createRealtimeConversation" })
            let start = try #require(probe.calls.first { $0.channel == "runs:startRealtime" })
            #expect(create.args == [.object(["accountId": .string("demo-account"), "assistantId": .string(mate.id)])])
            #expect(start.args.first?["runId"].string == probe.runID)
            #expect(session.voiceMate?.id == mate.id && session.voiceSpaceID == nil && session.selectedSpaceID == space.id)
            await session.voice.stop()
        } else {
            #expect(probe.creations == 0 && !session.voice.ownsCall)
            #expect(session.canStartVoice(runID: probe.runID))
        }
    }

    @Test @MainActor func microphoneConsentIsRequiredAndRevokingItEndsTheCall() async throws {
        let (session, backend, probe, media) = try await setup()
        defer { try? session.forget(); backend.shutdown() }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        await session.selectConversation(probe.runID)
        await session.startVoice(runID: probe.runID)
        #expect(!session.voice.ownsCall)
        #expect(!probe.calls.contains { $0.channel == "runs:startRealtime" })
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        await session.startVoice(runID: probe.runID)
        try await eventually { session.voice.phase == .connected }
        let transports = probe.transports.count
        session.leaveConversation(probe.runID); session.setActive(false)
        #expect(session.isConnected && session.voice.ownsCall && !media.closed && probe.transports.count == transports)
        session.setActive(true)
        #expect(probe.transports.count == transports)
        session.revokeConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        try await eventually { !session.voice.ownsCall }
        #expect(media.closed && session.hasConsent(providerID: "codex"))
        #expect(probe.calls.filter { $0.channel == "runs:stopRealtime" }.count == 1)
        await session.startVoice(runID: probe.runID)
        #expect(probe.calls.filter { $0.channel == "runs:startRealtime" }.count == 1)
        #expect(!probe.calls.contains { $0.channel == "runs:execute" })
    }

    @Test @MainActor func unknownCreationRetainsItsReceiptBlocksFreshSendsAndNeverRestartsVoiceOnRecovery() async throws {
        let (session, backend, probe, media) = try await setup()
        defer { try? session.forget(); backend.shutdown() }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        let space = try #require(session.spaces.first { $0.providerId == "codex" })
        session.selectSpace(space.id)
        session.selectTarget(HomeTarget(workspaceID: backend.defaultWorkspaceID), spaceID: space.id)
        let draft = session.homeDraft(for: space.id); draft.text = "Keep my draft"
        probe.unknownCreate = true
        await session.startVoice(spaceID: space.id)
        #expect(session.pendingVoiceConversation?.uncertain == true && media.closed && probe.creations == 1)
        await #expect(throws: MainsError.self) { try await session.send("Must not send", spaceID: space.id) }
        let recovered = try await session.checkVoiceConversation()
        #expect(recovered == probe.runID && session.pendingVoiceConversation == nil && probe.creations == 1)
        #expect(!session.voice.ownsCall && !probe.calls.contains { $0.channel == "runs:startRealtime" } && draft.text == "Keep my draft")
        let calls = probe.calls.filter { $0.channel == "runs:createRealtimeConversation" }
        #expect(calls.count == 2 && calls[0].commandID == calls[1].commandID && calls[0].args == calls[1].args)
    }

    @Test @MainActor func homeVoiceStartsWithSavedSettingsWithoutWaitingForConversationMetadata() async throws {
        let (session, backend, probe, _) = try await setup(supportsLocalMode: true)
        defer { try? session.forget(); backend.shutdown() }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        let space = try #require(session.spaces.first { $0.providerId == "codex" })
        session.selectSpace(space.id)
        session.selectTarget(HomeTarget(workspaceID: backend.defaultWorkspaceID), spaceID: space.id)
        let mode = space.mode == "work" ? "chat" : "work"
        try session.setSpaceMode(mode, spaceID: space.id)

        await session.startVoice(spaceID: space.id)
        try await eventually { session.voice.phase == .connected }
        let create = try #require(probe.calls.firstIndex { $0.channel == "runs:createRealtimeConversation" })
        let start = try #require(probe.calls.firstIndex { $0.channel == "runs:startRealtime" })
        #expect(create < start)
        #expect(!probe.calls.prefix(start).contains { $0.channel == "runs:getById" && $0.args == [.string(probe.runID)] })
        let createPayload = try #require(probe.calls[create].args.first)
        let startPayload = try #require(probe.calls[start].args.first)
        #expect(createPayload["mode"] == .string(mode))
        #expect(createPayload["workspaceId"] == .null)
        #expect(createPayload["conversationSettings"] != .null)
        #expect(startPayload["conversationSettings"] == .null)
    }

    @Test @MainActor func oldComputersRequireAnUpdateForVoiceInAnotherMode() async throws {
        let (session, backend, probe, _) = try await setup()
        defer { try? session.forget(); backend.shutdown() }
        let space = try #require(session.spaces.first { $0.providerId == "codex" })
        try session.setSpaceMode(space.mode == "work" ? "chat" : "work", spaceID: space.id)
        #expect(session.voiceStartAvailability(spaceID: space.id) == .modeHostUpdateRequired)
        await session.startVoice(spaceID: space.id)
        #expect(probe.creations == 0)
    }

    @Test @MainActor func stopRecoveryKeepsTheOriginalCommandAndPairingRetirementReleasesAllMedia() async throws {
        let (session, backend, probe, media) = try await setup()
        defer { backend.shutdown() }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID, scope: .microphoneAudio)
        await session.startVoice(runID: probe.runID)
        try await eventually { session.voice.phase == .connected }
        probe.unknownStop = true
        await session.voice.stop()
        #expect(media.closed && session.voice.phase == .stopFailed && !session.canStartVoice(runID: probe.runID))
        await session.voice.stop()
        let stops = probe.calls.filter { $0.channel == "runs:stopRealtime" }
        #expect(stops.count == 2 && stops[0].commandID == stops[1].commandID && stops[0].args == stops[1].args)
        try session.forget()
        #expect(!session.voice.ownsCall && session.voice.phase == .idle && session.pendingVoiceConversation == nil)
    }
}

import Foundation
import Testing
@testable import MainsCore

@Test func forksAnchorOnlyToTheLatestSettledResponse() {
    func row(_ id: String, _ kind: TranscriptRow.Kind, live: Bool = false) -> TranscriptRow {
        TranscriptRow(id: id, kind: kind, text: id, date: Date(), live: live, deferredArtifactID: nil)
    }
    let settled = [row("p1", .prompt), row("a1", .response), row("p2", .prompt), row("a2", .response)]
    #expect(TranscriptForkAnchor.rowID(in: settled, atLatest: true, active: false, hasLocalContinuation: false) == "a2")
    #expect(TranscriptForkAnchor.rowID(in: settled, atLatest: false, active: false, hasLocalContinuation: false) == nil)
    #expect(TranscriptForkAnchor.rowID(in: settled + [row("p3", .prompt), row("stream", .response, live: true)], atLatest: true, active: true, hasLocalContinuation: false) == "a2")
    #expect(TranscriptForkAnchor.rowID(in: settled, atLatest: true, active: true, hasLocalContinuation: true) == "a2")
    #expect(TranscriptForkAnchor.rowID(in: [row("stream", .response, live: true)], atLatest: true, active: true, hasLocalContinuation: false) == nil)
}

@Test func earlierClaudePagesRequireVerifiedMainRepliesAndAnUpdatedHost() throws {
    let stamp = Date()
    let overrides: [[String: JSONValue]] = [
        [:], [:], ["messagePhase": .string("commentary")], ["streaming": .bool(true)],
        ["isFromSubagent": .bool(true)], ["parentToolUseId": .string("child")],
        ["voiceWorkId": .string("voice")], ["providerMessageId": .string(" ")],
        ["forkHistory": .bool(false)], ["forkHistory": .bool(false)],
    ]
    var rows: [TranscriptRow] = []
    var reports: [Artifact] = []
    for (index, patch) in overrides.enumerated() {
        let id = index + 1
        let meta: [String: JSONValue] = ["source": .string("assistant.message"), "forkHistory": .bool(true),
            "messagePhase": .string("final_answer"), "providerMessageId": .string(id <= 2 ? "multi" : "reply-\(id)")]
        var row = TranscriptRow(id: "row-\(id)", kind: .response, text: "Text", date: stamp, live: false, deferredArtifactID: nil)
        row.sourceID = id
        row.turnID = id
        rows.append(row)
        reports.append(Artifact(id: id, runId: "source", kind: "report", content: row.text,
                                metadata: .object(meta.merging(patch) { _, value in value }), createdAt: stamp))
    }
    let turns = try JSONDecoder().decode([RunTurn].self, from: Data(#"[{"id":9,"status":"failed"},{"id":10,"status":"completed"}]"#.utf8))
    let page = HistoryPage(artifacts: reports, toolCalls: [], turns: turns, start: nil, end: nil, last: nil, hasOlder: false, hasNewer: true)
    func anchors(supported: Bool) -> [String: TranscriptForkAnchor] {
        TranscriptForkAnchor.targets(in: rows, page: page, providerID: "claude_code", active: false,
                                     hasLocalContinuation: false, supportsClaudeMessageFork: supported)
    }
    #expect(anchors(supported: false).isEmpty)
    #expect(anchors(supported: true) == ["row-2": .claudeMessage(2), "row-10": .claudeMessage(10)])
}

@MainActor private final class ForkProbe {
    struct Call { let args: [JSONValue]; let commandID: String? }
    var calls: [Call] = []
    var acceptedIDs: [String] = []
    var failBefore: MainsError?
    var failAfter: MainsError?
    var holdAfter = false
    var release: CheckedContinuation<Void, Never>?
    var corruptReply = false
}

@MainActor private final class ForkTransport: BackendTransport {
    let base: DemoTransport
    let probe: ForkProbe
    var onEvent: ((String, JSONValue) -> Void)? { get { base.onEvent } set { base.onEvent = newValue } }
    var onDisconnect: ((MainsError) -> Void)? { get { base.onDisconnect } set { base.onDisconnect = newValue } }
    init(_ backend: DemoBackend, _ probe: ForkProbe) { base = DemoTransport(backend: backend); self.probe = probe }
    func open(endpoint: URL, token: String) throws { try base.open(endpoint: endpoint, token: token) }
    func close() { base.close() }
    func perform(_ channel: String, args: [JSONValue], commandId: String?, timeout: TimeInterval) async throws -> JSONValue {
        if channel == "runs:fork" {
            probe.calls.append(.init(args: args, commandID: commandId))
            if let error = probe.failBefore { probe.failBefore = nil; throw error }
        }
        let response = try await base.perform(channel, args: args, commandId: commandId, timeout: timeout)
        if channel == "runs:fork" {
            if let id = response["runId"].string { probe.acceptedIDs.append(id) }
            if probe.holdAfter { probe.holdAfter = false; await withCheckedContinuation { probe.release = $0 } }
            if let error = probe.failAfter { probe.failAfter = nil; throw error }
            if probe.corruptReply { probe.corruptReply = false; return .object(["runId": response["runId"], "sourceRunId": .string("wrong-source")]) }
        }
        return response
    }
}

@Suite(.serialized) struct ConversationForkTests {
    @MainActor private func setup(providerID: String = "codex") async throws -> (BackendSession, DemoBackend, ForkProbe, String) {
        let backend = try DemoBackend(stepDelay: .milliseconds(2), streamDelay: .milliseconds(1)), probe = ForkProbe()
        let session = BackendSession(storage: MemoryStorage(), makeTransport: { _ in ForkTransport(backend, probe) })
        await session.restore(); session.setActive(true); try session.startDemo()
        try await eventually { session.isConnected }
        session.grantConsent(providerID: providerID, backendID: DemoBackend.backendID)
        let space = try #require(session.spaces.first { $0.providerId == providerID })
        let id = try await session.send("Source conversation", spaceID: space.id, workspaceID: backend.defaultWorkspaceID)
        await session.selectConversation(id)
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == id }?.status == "succeeded" }
        return (session, backend, probe, id)
    }

    @Test @MainActor func anEarlierClaudeMessageRetainsItsBoundaryAcrossDeliveryRecoveryAndNestedForks() async throws {
        let (session, backend, probe, sourceID) = try await setup(providerID: "claude_code")
        defer { session.exitDemo(); backend.shutdown() }
        _ = try await session.send("Later question", runID: sourceID)
        try await eventually { session.transcript.page?.turns.count == 2 && session.transcript.page?.turns.last?.status == "completed"
            && session.canForkConversation(sourceID) }
        func targets() -> [TranscriptForkAnchor] {
            let anchors = TranscriptForkAnchor.targets(in: session.transcript.rows, page: session.transcript.page,
                providerID: "claude_code", active: false, hasLocalContinuation: false, supportsClaudeMessageFork: session.supportsClaudeMessageFork)
            return session.transcript.rows.compactMap { anchors[$0.id] }
        }
        #expect(targets().count == 2)
        let anchor = try #require(targets().first)
        guard case .claudeMessage(let id) = anchor else { Issue.record("Expected a Claude reply"); return }
        probe.failAfter = .timeout
        await #expect(throws: MainsError.self) { try await session.forkConversation(sourceID, from: anchor) }
        let attempt = try #require(session.pendingFork)
        #expect(attempt.payload["lastMessageArtifactId"] == .number(Double(id)))
        #expect(attempt.payload["message"] == .null && attempt.payload["lastTurnId"] == .null)
        let child = try await session.checkForkDelivery()
        #expect(probe.calls.count == 2 && probe.calls.allSatisfy { $0.commandID == attempt.id && $0.args == [attempt.payload] })
        _ = try await session.readQueuedRun(child)
        await session.selectConversation(child)
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.map(\.text) == ["Source conversation"])
        #expect(session.transcript.page?.turns.isEmpty == true)
        let next = try #require(targets().last)
        #expect(next != anchor)
        let nested = try await session.forkConversation(child, from: next)
        #expect(nested != child && nested != sourceID)
    }

    @Test @MainActor func forkInheritsTheSourceWithoutConsumingItsDraftFilesHistoryOrQueue() async throws {
        let (session, backend, probe, sourceID) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        var settings = try #require(session.settings(forRunID: sourceID)); settings.model = "inherited-model"
        try await session.updateConversationSettings(settings, runID: sourceID)
        let source = try #require(session.conversations.first { $0.id == sourceID })
        let queue = session.messageQueue(for: sourceID), draft = session.draft(for: sourceID)
        queue.pause("Keep on the original conversation")
        draft.text = "Waiting on the source"; try session.submitQueuedDraft(sourceID)
        let queuedIDs = queue.messages.map(\.id)
        draft.text = "An unfinished draft"
        draft.attachments = [PromptAttachment(name: "notes.txt", type: "document", mimeType: "text/plain", bytes: Data("Notes".utf8))]
        let before = session.transcript.rows
        let id = try await session.forkConversation(sourceID)
        #expect(id != sourceID && session.pendingFork == nil && session.pendingMessage == nil)
        #expect(session.viewingRunID == sourceID && session.transcript.rows == before)
        #expect(draft.text == "An unfinished draft" && draft.attachments.count == 1 && queue.messages.map(\.id) == queuedIDs)
        let child = try #require(try await session.readQueuedRun(id))
        #expect(child.mode == source.mode && child.workspaceId == source.workspaceId && child.collectionId == source.collectionId)
        #expect(child.providerId == source.providerId && child.spaceId == source.spaceId)
        #expect(session.settings(forRunID: id) == settings)
        #expect(session.existingMessageQueue(for: id) == nil && !session.draft(for: id).hasContent)
        let call = try #require(probe.calls.first)
        #expect(call.commandID?.isEmpty == false)
        #expect(call.args == [.object(["sourceRunId": .string(sourceID), "accountId": .string("demo-account"), "expectedTarget": source.target.payload])])
        await session.selectConversation(id)
        #expect(!child.isActive && session.transcript.page?.turns.isEmpty == true)
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.map(\.text) == ["Source conversation"])
        #expect(session.transcript.rows.contains { $0.kind == .response })
    }

    @Test @MainActor func anEarlierReplyOpensIdleAndOnlyTheNextExplicitMessageStartsATurn() async throws {
        let (session, backend, probe, sourceID) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        _ = try await session.send("Later question", runID: sourceID)
        try await eventually { session.pendingMessage == nil && session.transcript.page?.turns.last?.status == "completed" &&
            session.transcript.page?.turns.count == 2 && session.canForkConversation(sourceID) }
        let targets = TranscriptForkAnchor.targets(in: session.transcript.rows, page: session.transcript.page, providerID: "codex",
                                                   active: false, hasLocalContinuation: false)
        let first = try #require(session.transcript.page?.turns.first?.metadata?["providerTurnId"].string)
        #expect(targets.count == 2 && targets.values.contains(.through(first)))
        let page = try #require(session.transcript.page)
        var turns = page.turns
        turns[0].metadata = .object(["providerTurnId": .string(first), "priorSession": .bool(true)])
        let changed = HistoryPage(artifacts: page.artifacts, toolCalls: page.toolCalls, turns: turns, start: page.start, end: page.end,
                                  last: page.last, hasOlder: page.hasOlder, hasNewer: page.hasNewer)
        let afterHandoff = TranscriptForkAnchor.targets(in: session.transcript.rows, page: changed, providerID: "codex",
                                                       active: false, hasLocalContinuation: false)
        #expect(afterHandoff.count == 1 && !afterHandoff.values.contains(.through(first)))
        let antigravity = TranscriptForkAnchor.targets(in: session.transcript.rows, page: page, providerID: "antigravity",
                                                       active: false, hasLocalContinuation: false)
        #expect(Array(antigravity.values) == [.latest])
        probe.failAfter = .timeout
        await #expect(throws: MainsError.self) { try await session.forkConversation(sourceID, from: .through(first)) }
        let attempt = try #require(session.pendingFork)
        #expect(attempt.payload["lastTurnId"].string == first && attempt.payload["message"] == .null)
        let id = try await session.checkForkDelivery()
        #expect(probe.calls.count == 2 && probe.calls.allSatisfy { $0.commandID == attempt.id && $0.args == [attempt.payload] })
        _ = try await session.readQueuedRun(id)
        await session.selectConversation(id)
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.map(\.text) == ["Source conversation"])
        #expect(session.transcript.page?.turns.isEmpty == true && !session.draft(for: id).hasContent)
        #expect(TranscriptForkAnchor.targets(in: session.transcript.rows, page: session.transcript.page, providerID: "codex",
            active: false, hasLocalContinuation: false).values.contains(.through(first)))
        _ = try await session.send("My new direction", runID: id)
        try await eventually { session.transcript.page?.turns.count == 1 && session.transcript.page?.turns.last?.status == "completed" }
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.map(\.text) == ["Source conversation", "My new direction"])
        await session.selectConversation(sourceID)
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.map(\.text) == ["Source conversation", "Later question"])
    }

    @Test @MainActor func consentOfflineAndActiveOrReplicaRunsCannotStartAFork() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        session.revokeConsent(providerID: "codex", backendID: DemoBackend.backendID)
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        #expect(probe.calls.isEmpty && session.pendingFork == nil)
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        var source = try #require(session.conversations.first { $0.id == id })
        source.status = "running"; #expect(!source.canFork)
        source.status = "queued"; #expect(!source.canFork)
        let replica = Conversation(id: "replica", accountId: source.accountId, providerId: source.providerId, mode: "chat", spaceId: nil,
                                   title: nil, status: "succeeded", model: nil, isArchived: false, isReplica: true, lastError: nil, createdAt: Date(), updatedAt: Date())
        #expect(!replica.canFork)
        session.setActive(false)
        #expect(!session.canForkConversation(id))
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        #expect(probe.calls.isEmpty)
    }

    @Test @MainActor func duplicateTapsAndFreshMessagesAreBlockedWhileAForkIsInFlight() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        probe.holdAfter = true
        let first = Task { try await session.forkConversation(id) }
        try await eventually { probe.release != nil }
        #expect(session.pendingFork?.status == .sending && !session.canForkConversation(id))
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        await #expect(throws: MainsError.self) { try await session.send("Do not race the fork", runID: id) }
        probe.release?.resume(); probe.release = nil
        _ = try await first.value
        #expect(probe.calls.count == 1 && session.pendingFork == nil)
    }

    @Test(arguments: [false, true]) @MainActor func anUnknownOrMalformedReplyRecoversTheOriginalForkAfterReconnect(malformed: Bool) async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        if malformed { probe.corruptReply = true } else { probe.failAfter = .timeout }
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        let original = try #require(session.pendingFork)
        #expect(original.status == .uncertain && session.pendingMessage == nil)
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        await #expect(throws: MainsError.self) { try await session.send("Never start a second command", runID: id) }
        session.setActive(false); session.setActive(true)
        try await eventually { session.isConnected }
        #expect(session.pendingFork?.id == original.id)
        let forkID = try await session.checkForkDelivery()
        #expect(session.pendingFork == nil && probe.calls.count == 2)
        #expect(probe.calls.allSatisfy { $0.commandID == original.id && $0.args == [original.payload] })
        #expect(probe.acceptedIDs == [forkID, forkID], "The demo receipt replays one idle child.")
    }

    @Test @MainActor func aDefiniteForkRefusalLeavesTheSourceUsable() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        probe.failBefore = .server("Provider does not support session forking")
        await #expect(throws: MainsError.self) { try await session.forkConversation(id) }
        #expect(session.pendingFork == nil && session.canForkConversation(id))
        #expect(probe.acceptedIDs.isEmpty && session.viewingRunID == id)
    }

    @Test @MainActor func aRetiredPairingsLateForkAcknowledgementCannotChangeTheNewSession() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        probe.holdAfter = true
        let task = Task { try await session.forkConversation(id) }
        try await eventually { probe.release != nil }
        session.exitDemo(); try session.startDemo()
        try await eventually { session.isConnected }
        await session.selectConversation(DemoBackend.tourID)
        let before = session.transcript.rows
        probe.release?.resume(); probe.release = nil
        await #expect(throws: MainsError.changedBackend) { try await task.value }
        #expect(session.pendingFork == nil && session.viewingRunID == DemoBackend.tourID && session.transcript.rows == before)
    }
}

extension SessionIntegrationTests {
    @Test @MainActor func forkUsesTheExistingWireContractAndReplaysOneChildAcrossLostReplies() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true)
        defer { session.setActive(false) }
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        try await session.pair(PairingLink("mains://pair#code=ios-test-design&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: "ios-fixture")
        await session.selectConversation("fixture-run")
        let source = try #require(session.conversations.first { $0.id == "fixture-run" })
        let settings = try #require(session.settings(forRunID: source.id))
        let draft = session.draft(for: source.id); draft.text = "Keep writing on the original"
        func fault(_ behavior: String) async throws {
            var request = URLRequest(url: URL(string: endpoint + "/test/fork")!)
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["behavior": behavior])
            _ = try await URLSession.shared.data(for: request)
        }
        try await fault("unknown")
        await #expect(throws: MainsError.self) { try await session.forkConversation(source.id) }
        let pending = try #require(session.pendingFork)
        #expect(pending.status == .uncertain && session.viewingRunID == source.id)
        let firstID = try await session.checkForkDelivery()
        let child = try #require(try await session.readQueuedRun(firstID))
        #expect(child.mode == source.mode && child.providerId == source.providerId && child.spaceId == source.spaceId)
        #expect(child.workspaceId == source.workspaceId && child.collectionId == source.collectionId)
        #expect(session.settings(forRunID: firstID) == settings)
        let original = session.transcript.rows.filter { $0.kind == .prompt || $0.kind == .response }.map(\.text)
        #expect(!original.isEmpty && session.transcript.rows.contains { $0.kind == .tool })
        await session.selectConversation(firstID)
        #expect(!child.isActive)
        #expect(session.transcript.rows.map(\.text) == original)
        #expect(pending.payload["message"] == .null && !session.draft(for: firstID).hasContent)
        await session.selectConversation(source.id)
        try await fault("disconnect")
        let secondID = try await session.forkConversation(source.id)
        #expect(firstID != secondID && session.pendingFork == nil && draft.text == "Keep writing on the original")
        await session.refresh()
        #expect(session.conversations.count == 3, "Each original command creates exactly one fork.")
        let (data, _) = try await URLSession.shared.data(from: URL(string: endpoint + "/observations")!)
        let calls = try JSONDecoder().decode([JSONValue].self, from: data).filter { $0["channel"].string == "runs:fork" }
        #expect(calls.count == 4 && Set(calls.compactMap { $0["commandId"].string }).count == 2)
        #expect(calls.filter { $0["commandId"].string == pending.id }.count == 2)
        #expect(calls.allSatisfy { $0["args"].array == [pending.payload] })
    }
}

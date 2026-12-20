import Foundation
import Testing
@testable import MainsCore

@MainActor private final class ChatActionProbe {
    struct Call { let channel: String; let args: [JSONValue]; let commandID: String? }
    var calls: [Call] = []
    var failBefore: MainsError?
    var failAfter: MainsError?
    var holdAfter = false
    var release: CheckedContinuation<Void, Never>?
    var corruptReply = false
    var holdSnapshot = false
    var releaseSnapshot: CheckedContinuation<Void, Never>?
    var runOverrides: [String: [String: JSONValue]] = [:]
    var omittedRecentRunID: String?
    var disabledProviderID: String?
    var holdCodePage = false
    var legacySidebar = false
    var codeReads: [String] = []
    var releaseCodePage: CheckedContinuation<Void, Never>?
}

@MainActor private final class ChatActionTransport: BackendTransport {
    let base: DemoTransport
    let probe: ChatActionProbe
    var onEvent: ((String, JSONValue) -> Void)? { get { base.onEvent } set { base.onEvent = newValue } }
    var onDisconnect: ((MainsError) -> Void)? { get { base.onDisconnect } set { base.onDisconnect = newValue } }
    init(_ backend: DemoBackend, _ probe: ChatActionProbe) { base = DemoTransport(backend: backend); self.probe = probe }
    func open(endpoint: URL, token: String) throws { try base.open(endpoint: endpoint, token: token) }
    func close() { base.close() }
    func perform(_ channel: String, args: [JSONValue], commandId: String?, timeout: TimeInterval) async throws -> JSONValue {
        let action = ["runs:handoffInPlace", "runs:archive", "runs:delete", "runs:moveToCollection", "runs:rename", "runs:setPinned", "workspace:mobileManage"].contains(channel)
        if action {
            probe.calls.append(.init(channel: channel, args: args, commandID: commandId))
            if let error = probe.failBefore { probe.failBefore = nil; throw error }
        }
        var result = try await base.perform(channel, args: args, commandId: commandId, timeout: timeout)
        if channel == "backend:describe", probe.legacySidebar {
            var fields = result.objectValue
            fields["capabilities"] = .array(result["capabilities"].array.filter { $0.string != "mobileCodeSidebar" })
            result = .object(fields)
        }
        if channel == "runs:listChatSections" || channel == "runs:listMobileCodeChats" { probe.codeReads.append(channel) }
        if channel == "runs:listMobileCodeChats", probe.holdCodePage {
            probe.holdCodePage = false
            await withCheckedContinuation { probe.releaseCodePage = $0 }
        }
        if channel == "providers:getEnabled", let disabled = probe.disabledProviderID {
            result = .array(result.array.filter { $0["id"].string != disabled })
        }
        if channel == "runs:getAll", probe.holdSnapshot {
            probe.holdSnapshot = false
            await withCheckedContinuation { probe.releaseSnapshot = $0 }
        }
        if action {
            if probe.holdAfter { probe.holdAfter = false; await withCheckedContinuation { probe.release = $0 } }
            if let error = probe.failAfter { probe.failAfter = nil; throw error }
            if probe.corruptReply { probe.corruptReply = false; return .object(["id": .string("wrong-chat")]) }
        }
        func patch(_ row: JSONValue) -> JSONValue {
            guard let id = row["id"].string, let overrides = probe.runOverrides[id] else { return row }
            var fields = row.objectValue; fields.merge(overrides) { _, new in new }; return .object(fields)
        }
        if channel == "runs:getAll" {
            result = .array(result.array.filter { $0["id"].string != probe.omittedRecentRunID }.map(patch))
        }
        if channel == "runs:getById", result != .null { result = patch(result) }
        return result
    }
}

@Suite(.serialized) struct ConversationActionsTests {
    @MainActor private func setup(_ mode: String = "work") async throws -> (BackendSession, DemoBackend, ChatActionProbe, String) {
        let backend = try DemoBackend(stepDelay: .milliseconds(2), streamDelay: .milliseconds(1)), probe = ChatActionProbe()
        let session = BackendSession(storage: MemoryStorage(), makeTransport: { _ in ChatActionTransport(backend, probe) })
        await session.restore(); session.setActive(true); try session.startDemo()
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        try session.setSpaceMode(mode, spaceID: "codex")
        let id = try await session.send("Chat to organize", spaceID: "codex", workspaceID: mode == "developer" ? backend.defaultWorkspaceID : nil)
        await session.selectConversation(id)
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == id }?.status == "succeeded" }
        return (session, backend, probe, id)
    }

    @Test(arguments: ["developer", "work", "chat"])
    @MainActor func handoffPreservesConversationAndDraftUntilTheUserSends(mode: String) async throws {
        let (session, backend, probe, id) = try await setup(mode)
        defer { session.exitDemo(); backend.shutdown() }
        let source = try #require(session.conversations.first { $0.id == id })
        let choices = try await session.handoffTargets(id)
        #expect(!choices.contains { $0.providerId == source.providerId })
        let target = try #require(choices.first { $0.providerId == "claude_code" })
        let draft = session.draft(for: id)
        draft.text = "Keep my unfinished reply"
        draft.insert(ContextSkill(name: "review", displayName: "Review"),
                     scope: session.contextScope(providerID: source.providerId, workspaceID: source.workspaceId))
        let file = PromptAttachment(name: "notes.txt", type: "document", mimeType: "text/plain", bytes: Data("Notes".utf8))
        draft.attachments = [file]
        let rows = session.transcript.rows.map(\.id)
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: .handoff(target)) }
        #expect(probe.calls.isEmpty)
        session.grantConsent(providerID: target.providerId, backendID: DemoBackend.backendID)
        try await session.manageConversation(id, action: .handoff(target))
        let current = try #require(session.conversations.first { $0.id == id })
        #expect(current.providerId == "claude_code" && current.spaceId == target.spaceId)
        #expect(current.providerIDs == ["codex", "claude_code"])
        #expect(current.workspaceId == source.workspaceId && current.mode == source.mode && current.model != source.model)
        #expect(session.viewingRunID == id && !current.isActive && session.pendingMessage == nil)
        #expect(draft.text.contains("Keep my unfinished reply") && draft.attachments == [file] && draft.contextSkills.isEmpty)
        #expect(session.transcript.rows.map(\.id) == rows)
        #expect(!session.canManageConversation(id, action: .handoff(target)))
        #expect(probe.calls.count == 1 && probe.calls.first?.args == [target.payload])
        #expect(probe.calls.first?.commandID?.isEmpty == false)
    }

    @Test @MainActor func handoffKeepsPromptColorsAndNewChatFollowsOnlyAnAcceptedSend() async throws {
        let (session, backend, _, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let choices = try await session.handoffTargets(id)
        let target = try #require(choices.first { $0.providerId == "claude_code" })
        session.grantConsent(providerID: target.providerId, backendID: DemoBackend.backendID)
        try await session.manageConversation(id, action: .handoff(target))
        session.selectSpace(target.spaceId)
        try session.beginNewChat(mode: "work")
        #expect(session.selectedSpace?.providerId == "codex")
        let model = try #require(session.settings(forRunID: id)?.model)
        var settings = ComposerSettings.defaults(provider: target.providerId, model: model, config: ["effortLevel": .string("high")])
        settings.config["planMode"] = .bool(true)
        _ = try await session.send("Continue with Claude", runID: id, settings: settings)
        try await eventually { session.pendingMessage == nil && session.transcript.page?.turns.count == 2 }
        let rows = session.transcript.display(pending: nil, runID: id, providerID: "claude_code").rows.filter { $0.kind == .prompt }
        #expect(rows.map(\.promptProvider?.current.providerID) == ["codex", "claude_code"])
        #expect(rows.compactMap(\.promptProvider?.handoffFrom?.providerID) == ["codex"])
        session.setSettings(.init(model: "unsent", config: ["goalMode": .bool(true)]), spaceID: target.spaceId)
        session.selectSpace("codex")
        try session.beginNewChat(mode: "chat")
        let selected = try #require(session.selectedSpace)
        #expect(selected.id == target.spaceId && selected.mode == "chat")
        let restored = session.settings(for: selected)
        #expect(restored.model == model && restored.effort(provider: selected.providerId) == "high")
        #expect(restored.config["planMode"] == .bool(false) && restored.config["goalMode"] == .bool(false))
    }

    @Test @MainActor func draftSwitchPreservesTargetAndFilesWithoutOverwritingADraft() async throws {
        let (session, backend, _, _) = try await setup("developer")
        defer { session.exitDemo(); backend.shutdown() }
        let target = try #require(session.draftSpaces(mode: "developer").first { $0.providerId == "claude_code" })
        #expect(session.draftSpaces(mode: "work").allSatisfy { ["codex", "claude_code"].contains($0.providerId) })
        session.selectTarget(HomeTarget(workspaceID: backend.defaultWorkspaceID), spaceID: "codex")
        let source = session.homeDraft(for: "codex"), destination = session.homeDraft(for: target.id)
        source.text = "Keep this"
        source.insert(ContextSkill(name: "review", displayName: "Review"),
                      scope: session.contextScope(providerID: "codex", workspaceID: backend.defaultWorkspaceID))
        let file = PromptAttachment(name: "notes.txt", type: "document", mimeType: "text/plain", bytes: Data("Notes".utf8))
        source.attachments = [file]
        destination.text = "Older draft"
        #expect(throws: MainsError.self) { try session.switchDraftProvider(from: "codex", to: target.id, mode: "developer") }
        #expect(source.hasContent && destination.text == "Older draft" && session.selectedSpaceID == "codex")
        destination.text = ""
        try session.switchDraftProvider(from: "codex", to: target.id, mode: "developer")
        #expect(!source.hasContent && destination.text.contains("Keep this") && destination.attachments == [file])
        #expect(destination.contextSkills.isEmpty && session.selectedSpaceID == target.id)
        #expect(session.homeTargets[target.id]?.workspaceID == backend.defaultWorkspaceID)
        try session.beginNewChat(mode: "developer")
        #expect(session.selectedSpaceID == "codex")
    }

    @Test @MainActor func codeOnlyAndDisabledLastSendsChooseDifferentFallbacks() async throws {
        let (session, backend, probe, _) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let cursor = try #require(session.draftSpaces(mode: "developer").first { $0.providerId == "cursor" })
        let claude = try #require(session.draftSpaces(mode: "work").first { $0.providerId == "claude_code" })
        session.grantConsent(providerID: "cursor", backendID: DemoBackend.backendID)
        _ = try await session.send("Code only", spaceID: cursor.id, mode: "developer", workspaceID: backend.defaultWorkspaceID,
                                   settings: .init(model: "composer-2.5"))
        session.selectSpace(claude.id)
        try session.beginNewChat(mode: "work")
        #expect(session.selectedSpaceID == claude.id)
        try session.beginNewChat(mode: "developer")
        #expect(session.selectedSpaceID == cursor.id && session.settings(for: cursor).model == "composer-2.5")
        probe.disabledProviderID = "cursor"
        await session.refresh()
        try await eventually { !session.draftSpaces(mode: "developer").contains { $0.id == cursor.id } }
        session.selectSpace(claude.id)
        try session.beginNewChat(mode: "work")
        #expect(session.selectedSpaceID == "codex")
    }

    @Test func promptOwnershipHandlesSteersReturnsAndGaps() throws {
        func turn(_ id: Int, _ index: Int, _ model: String, _ provider: String? = nil, prior: Bool = false) throws -> RunTurn {
            var metadata: [String: JSONValue] = [:]
            if let provider { metadata["handoffProviderId"] = .string(provider) }
            if prior || provider != nil { metadata["priorSession"] = .bool(true) }
            return try JSONValue.object(["id": .number(Double(id)), "turnIndex": .number(Double(index)), "model": .string(model),
                                         "status": .string("completed"), "metadata": .object(metadata)]).decode(RunTurn.self)
        }
        func prompt(_ id: Int, turn: Int? = nil, steer: Bool = false) -> Artifact {
            var metadata: [String: JSONValue] = [:]
            if let turn { metadata["turnId"] = .number(Double(turn)) }
            if steer { metadata["delivery"] = .string("steer") }
            return Artifact(id: id, runId: "run", kind: "user-prompt", content: "Prompt \(id)",
                            metadata: .object(metadata), createdAt: Date(timeIntervalSince1970: Double(id)))
        }
        var transcript = Transcript()
        let turns = try [turn(10, 0, "claude-opus-5-5", "claude_code"), turn(11, 1, "gpt-6.1-terra", "codex"),
                         turn(12, 2, "gpt-6.1-terra", "cursor"), turn(15, 5, "gpt-6.3-astra")]
        transcript.replace(.init(artifacts: [prompt(1), prompt(2, turn: 11), prompt(3, turn: 11, steer: true), prompt(4), prompt(5, turn: 15)],
                                 toolCalls: [], turns: turns.reversed(), start: nil, end: nil, last: nil, hasOlder: false, hasNewer: false))
        let rows = transcript.display(pending: nil, runID: "run", providerID: "codex").rows
        #expect(rows.map(\.promptProvider?.current.providerID) == ["claude_code", "codex", "codex", "cursor", "codex"])
        #expect(rows.compactMap(\.promptProvider?.handoffFrom?.label) == ["Opus 5.5", "6.1 Terra"])
        #expect(rows.map(\.promptProvider?.handoffFrom?.providerID) == [nil, "claude_code", nil, "codex", nil])
        let older = try [turn(10, 0, "shared", prior: true), turn(11, 1, "shared")]
        transcript.replace(.init(artifacts: [prompt(1), prompt(2)], toolCalls: [], turns: older,
                                 start: nil, end: nil, last: nil, hasOlder: false, hasNewer: false))
        let legacy = transcript.display(pending: nil, runID: "run", providerID: "codex", previousProviderIDs: ["cursor"])
        #expect(legacy.rows.last?.promptProvider?.handoffFrom?.providerID == "cursor")
        let ambiguous = transcript.display(pending: nil, runID: "run", providerID: "codex", previousProviderIDs: ["cursor", "claude_code"])
        #expect(ambiguous.rows.last?.promptProvider?.handoffFrom == nil)
    }

    @Test @MainActor func handoffChecksItsOriginalReceiptAndRejectsStaleChoices() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let choices = try await session.handoffTargets(id)
        let target = try #require(choices.first { $0.providerId == "claude_code" })
        session.grantConsent(providerID: target.providerId, backendID: DemoBackend.backendID)
        probe.failAfter = .timeout
        await #expect(throws: MainsError.timeout) { try await session.manageConversation(id, action: .handoff(target)) }
        let pending = try #require(session.pendingConversationAction)
        #expect(pending.status == .uncertain)
        await #expect(throws: MainsError.self) { try await session.send("Do not race a switch", runID: id) }
        session.setActive(false); session.setActive(true)
        try await eventually { session.isConnected }
        try await session.checkConversationAction()
        #expect(session.pendingConversationAction == nil && probe.calls.count == 2)
        #expect(probe.calls[0].commandID == pending.id && probe.calls[1].commandID == pending.id)
        #expect(probe.calls[0].args == probe.calls[1].args)
        #expect(session.conversations.first { $0.id == id }?.providerId == target.providerId)
        #expect(!session.canManageConversation(id, action: .handoff(target)))
    }

    @Test @MainActor func handoffCannotBypassAPausedPhoneQueue() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let targets = try await session.handoffTargets(id)
        let target = try #require(targets.first)
        session.grantConsent(providerID: target.providerId, backendID: DemoBackend.backendID)
        let queue = session.messageQueue(for: id)
        queue.pause("Waiting")
        session.draft(for: id).text = "For this provider only"
        try session.submitQueuedDraft(id)
        await #expect(throws: MainsError.self) { try await session.handoffTargets(id) }
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: .handoff(target)) }
        #expect(probe.calls.isEmpty && queue.messages.count == 1)
    }

    @Test(arguments: ["work", "chat"]) @MainActor func projectMovesKeepTheChatAndDraftAndUseAnExplicitNullToDetach(mode: String) async throws {
        let (session, backend, probe, id) = try await setup(mode)
        defer { session.exitDemo(); backend.shutdown() }
        let project = try #require(session.collections.first)
        let source = try #require(session.conversations.first { $0.id == id })
        let rows = session.transcript.rows
        let draft = session.draft(for: id); draft.text = "Keep my unfinished reply"
        try await session.manageConversation(id, action: .moveToProject(project.id))
        try await eventually { session.conversations.first { $0.id == id }?.collectionId == project.id }
        let moved = try #require(session.conversations.first { $0.id == id })
        #expect(moved.id == source.id && moved.mode == source.mode && moved.providerId == source.providerId && moved.workspaceId == source.workspaceId)
        #expect(session.viewingRunID == id && session.transcript.rows == rows && draft.text == "Keep my unfinished reply")
        try await session.manageConversation(id, action: .moveToProject(nil))
        try await eventually { session.conversations.first { $0.id == id }?.collectionId == nil }
        #expect(probe.calls.count == 2)
        #expect(probe.calls[0].args == [.object(["runId": .string(id), "accountId": .string("demo-account"), "collectionId": .string(project.id)])])
        #expect(probe.calls[1].args[0]["collectionId"] == .null)
        #expect(probe.calls.allSatisfy { $0.commandID?.isEmpty == false })
    }

    @Test(arguments: ["work", "chat", "developer"])
    @MainActor func olderPinsStayReachableBeyondTheRecentWindow(mode: String) async throws {
        let (session, backend, probe, id) = try await setup(mode)
        defer { session.exitDemo(); backend.shutdown() }
        try await session.manageConversation(id, action: .rename("Release notes"))
        try await eventually { session.conversations.first { $0.id == id }?.title == "Release notes" }
        try await session.manageConversation(id, action: .setPinned(true))
        try await eventually { session.conversations.first { $0.id == id }?.pinnedAt != nil }
        session.leaveConversation(id)
        probe.omittedRecentRunID = id
        await session.refresh()
        try await eventually { session.conversations.first { $0.id == id }?.pinnedAt != nil }
        #expect(session.conversations.filter { $0.id == id }.count == 1)
        try await session.manageConversation(id, action: .setPinned(false))
        try await eventually { !session.conversations.contains { $0.id == id } }
    }

    @Test @MainActor func codeSidebarOnOlderComputersKeepsRecentChatsInTheirProjectWithoutSectionReads() async throws {
        let backend = try DemoBackend(), probe = ChatActionProbe()
        probe.legacySidebar = true
        let session = BackendSession(storage: MemoryStorage(), makeTransport: { _ in ChatActionTransport(backend, probe) })
        defer { session.exitDemo(); backend.shutdown() }
        await session.restore()
        session.setActive(true)
        try session.startDemo()
        try await eventually { session.isConnected }
        #expect(!session.supportsCodeSidebar)
        #expect(session.codeSidebar.sections.isEmpty)
        let project = try #require(session.codeSidebar.projects.first { $0.chats.contains { $0.chatSectionId != nil } })
        try await session.loadCodeChats(project, showing: 5)
        #expect(probe.codeReads.isEmpty)
        #expect(session.codeChatPages.isEmpty)
    }

    @Test @MainActor func codeSidebarReadsOlderMembersWithoutSelectingThemAndRejectsStalePages() async throws {
        let (session, backend, probe, selected) = try await setup("developer")
        defer { session.exitDemo(); backend.shutdown() }
        let release = try #require(session.codeSidebar.sections.first { $0.title == "Release" })
        let scope = try #require(release.scope)
        let older = try #require(release.chats.first?.id)
        probe.omittedRecentRunID = older
        await session.refresh()
        try await eventually { !session.conversations.contains { $0.id == older } }
        probe.holdCodePage = true
        let stale = Task { try await session.loadCodeChats(release, showing: 10) }
        defer { probe.releaseCodePage?.resume() }
        try await eventually { probe.releaseCodePage != nil }
        let revision = session.codeSidebarRevision
        await session.refresh()
        try await eventually { session.codeSidebarRevision > revision }
        probe.releaseCodePage?.resume()
        probe.releaseCodePage = nil
        try await stale.value
        #expect(session.codeChatPages[scope] == nil)
        try await session.loadCodeChats(release, showing: 10)
        #expect(session.codeChatPages[scope]?.chats.contains { $0.id == older } == true)
        #expect(!session.conversations.contains { $0.id == older })
        #expect(session.viewingRunID == selected)
        try await session.manageConversation(older, action: .setPinned(true))
        try await eventually { session.codeSidebar.pinned?.chats.contains { $0.id == older } == true }
        try await session.manageConversation(older, action: .setPinned(false))
        try await eventually { !session.conversations.contains { $0.id == older } }
        try await session.loadCodeChats(release, showing: 10)
        #expect(session.codeChatPages[scope]?.chats.contains { $0.id == older } == true)
        session.toggleCodeGroup(release)
        #expect(session.codeSidebarPreferences.collapsed.contains(release.id))
        #expect(session.codeChatPages[scope] == nil)
        try await session.loadCodeChats(release, showing: 10)
        #expect(session.codeChatPages[scope] == nil)
        #expect(session.viewingRunID == selected)
    }

    @Test @MainActor func anUnconfirmedWorktreeReusesItsReceiptAndCreatesOneWorkspace() async throws {
        let (session, backend, probe, _) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let source = try #require(session.workspaces.first { $0.id == backend.defaultWorkspaceID })
        let originalIDs = Set(session.workspaces.map(\.id))
        probe.failAfter = .timeout
        await #expect(throws: MainsError.timeout) { try await session.manageWorkspace(source.id, action: .newWorktree) }
        #expect(session.pendingWorkspaceAction?.status == .uncertain)
        session.retry()
        try await eventually { session.isConnected }
        try await session.checkWorkspaceAction()
        let created = session.workspaces.filter { !originalIDs.contains($0.id) }
        let worktree = try #require(created.first)
        #expect(created.count == 1 && worktree.projectId == source.projectId)
        #expect(probe.calls.count == 2 && probe.calls[0].commandID == probe.calls[1].commandID)
        let branch = try #require(session.gitStates.first { $0.workspaceId == worktree.id }?.branch)
        try await session.manageWorkspace(worktree.id, action: .renameBranch(expected: branch, name: "feature/ios-sidebar"))
        try await eventually { session.gitStates.first { $0.workspaceId == worktree.id }?.branch == "feature/ios-sidebar" }
    }

    @Test(arguments: ["developer", "work", "chat"], [false, true]) @MainActor func retirementWorksInEveryModeOnlyAfterAcknowledgement(mode: String, deleting: Bool) async throws {
        let (session, backend, probe, id) = try await setup(mode)
        defer { session.exitDemo(); backend.shutdown() }
        let draft = session.draft(for: id); draft.text = "Unsent reply"
        probe.holdAfter = true
        let task = Task { try await session.manageConversation(id, action: deleting ? .delete : .archive) }
        try await eventually { probe.release != nil }
        #expect(session.pendingConversationAction?.status == .sending)
        #expect(session.retiredConversation == nil)
        #expect(!session.canManageConversation(id, action: .archive))
        await #expect(throws: MainsError.self) { try await session.send("Do not race retirement", runID: id) }
        probe.release?.resume(); probe.release = nil
        try await task.value
        #expect(session.pendingConversationAction == nil && session.retiredConversation?.runID == id)
        #expect(session.viewingRunID == nil && session.transcript.rows.isEmpty)
        #expect(!session.conversations.contains { $0.id == id })
        let canonical = try backend.invoke("runs:getById", args: [.string(id)])
        if deleting {
            #expect(canonical == .null && session.draft(for: id).text.isEmpty)
        } else {
            #expect(canonical["isArchived"] == .bool(true) && session.draft(for: id).text == "Unsent reply")
        }
        #expect(probe.calls.count == 1)
    }

    @Test(arguments: [ConversationAction.archive, .delete, .moveToProject(nil)]) @MainActor func lostRepliesRecoverTheOriginalCommandAfterReconnect(kind: ConversationAction) async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let action: ConversationAction = kind.retiresConversation ? kind : .moveToProject(try #require(session.collections.first).id)
        probe.failAfter = .timeout
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: action) }
        let pending = try #require(session.pendingConversationAction)
        #expect(pending.status == .uncertain && session.retiredConversation == nil)
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: action) }
        await #expect(throws: MainsError.self) { try await session.send("Do not replace an uncertain command", runID: id) }
        session.setActive(false); session.setActive(true)
        try await eventually { session.isConnected }
        try await session.checkConversationAction()
        #expect(session.pendingConversationAction == nil && probe.calls.count == 2)
        #expect(probe.calls[0].commandID == pending.id && probe.calls[1].commandID == pending.id)
        #expect(probe.calls[0].args == probe.calls[1].args)
    }

    @Test @MainActor func aRecoveredMoveReadsCurrentMetadataInsteadOfReplayingItsOldProject() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let project = try #require(session.collections.first)
        probe.corruptReply = true
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: .moveToProject(project.id)) }
        #expect(session.pendingConversationAction?.status == .uncertain)
        _ = try backend.invoke("runs:moveToCollection", args: [.object([
            "runId": .string(id), "accountId": .string("demo-account"), "collectionId": .null,
        ])], commandID: UUID().uuidString)
        try await session.checkConversationAction()
        await session.refresh()
        #expect(session.conversations.first { $0.id == id }?.collectionId == nil)
    }

    @Test @MainActor func replicaActiveOfflineAndDeveloperMovesRefuseBeforeSending() async throws {
        let (session, backend, probe, id) = try await setup("developer")
        defer { session.exitDemo(); backend.shutdown() }
        #expect(!session.canManageConversation(id, action: .moveToProject(nil)))
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: .moveToProject(nil)) }
        probe.runOverrides[id] = ["isReplica": .bool(true)]
        await session.refresh()
        // refresh() can join an already scheduled snapshot read. Wait for the
        // requested metadata, rather than asserting against the previous row.
        try await eventually { session.conversations.first { $0.id == id }?.isReplica == true }
        #expect(!session.canManageConversation(id, action: .delete))
        probe.runOverrides[id] = ["status": .string("running")]
        await session.refresh()
        try await eventually { session.conversations.first { $0.id == id }?.status == "running" }
        #expect(!session.canManageConversation(id, action: .archive))
        probe.runOverrides = [:]; await session.refresh()
        try await eventually {
            session.conversations.contains { $0.id == id && $0.status == "succeeded" && $0.isReplica != true }
        }
        session.setActive(false)
        #expect(!session.canManageConversation(id, action: .delete))
        #expect(probe.calls.isEmpty)
    }

    @Test @MainActor func lateRetirementDoesNotLeaveAnotherViewedChatOrReplacementPairing() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let other = try await session.send("Another chat", spaceID: "codex")
        await session.selectConversation(other)
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == other }?.status == "succeeded" }
        await session.selectConversation(id)
        probe.holdAfter = true
        let task = Task { try await session.manageConversation(id, action: .archive) }
        try await eventually { probe.release != nil }
        await session.selectConversation(other)
        let rows = session.transcript.rows
        probe.release?.resume(); probe.release = nil
        try await task.value
        #expect(session.viewingRunID == other && session.transcript.rows == rows)
        probe.holdAfter = true
        let deleting = Task { try await session.manageConversation(other, action: .delete) }
        try await eventually { probe.release != nil }
        session.exitDemo()
        probe.release?.resume(); probe.release = nil
        await #expect(throws: MainsError.self) { try await deleting.value }
        #expect(session.pendingConversationAction == nil && session.retiredConversation == nil && session.conversations.isEmpty)
    }

    @Test @MainActor func refusalKeepsTheChatAndDraftAndReleasesAdmission() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        session.draft(for: id).text = "Keep this"
        probe.failBefore = .server("Stop the active reply first")
        await #expect(throws: MainsError.self) { try await session.manageConversation(id, action: .delete) }
        #expect(session.pendingConversationAction == nil && session.retiredConversation == nil)
        #expect(session.conversations.contains { $0.id == id } && session.draft(for: id).text == "Keep this")
        #expect(session.canManageConversation(id, action: .delete))
    }

    @Test @MainActor func anOlderSnapshotCannotResurrectAConfirmedDeletionAndQueuedInputCannotRaceIt() async throws {
        let (session, backend, probe, id) = try await setup()
        defer { session.exitDemo(); backend.shutdown() }
        let queue = session.messageQueue(for: id)
        queue.pause("Wait for manual resume")
        session.draft(for: id).text = "Queued input"
        try session.submitQueuedDraft(id)
        #expect(queue.messages.count == 1)
        probe.holdSnapshot = true
        let read = Task { await session.refresh() }
        try await eventually { probe.releaseSnapshot != nil }
        probe.holdAfter = true
        let deleting = Task { try await session.manageConversation(id, action: .delete) }
        try await eventually { probe.release != nil }
        await session.resumeMessageQueue(id)
        #expect(queue.messages.count == 1 && !queue.busy)
        probe.release?.resume(); probe.release = nil
        try await deleting.value
        probe.releaseSnapshot?.resume(); probe.releaseSnapshot = nil
        await read.value
        #expect(!session.conversations.contains { $0.id == id })
        #expect(session.existingMessageQueue(for: id) == nil && queue.messages.isEmpty)
    }
}

import Foundation
import Testing
@testable import MainsCore

@Suite(.serialized)
struct DemoTests {
    @Test(arguments: ["codex", "claude_code"]) @MainActor
    func steerAddsFilesAndContextToTheCurrentDemoTurnWithoutRestartingIt(providerID: String) async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(100), streamDelay: .milliseconds(5))
        let session = BackendSession(storage: MemoryStorage(), makeTransport: { _ in DemoTransport(backend: backend) })
        await session.restore(); session.setActive(true); try session.startDemo()
        defer { session.exitDemo(); backend.shutdown() }
        try await eventually { session.isConnected }
        session.grantConsent(providerID: providerID, backendID: DemoBackend.backendID)
        let space = try #require(session.spaces.first { $0.providerId == providerID })
        let id = try await session.send("Review the sample workspace", spaceID: space.id, workspaceID: backend.defaultWorkspaceID)
        await session.selectConversation(id)
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == id }?.canSteer == true }
        let turn = try #require(session.transcript.page?.turns.last)
        session.setHistoryFollowing(false)
        let scope = session.contextScope(providerID: providerID, workspaceID: session.conversations.first { $0.id == id }?.workspaceId)
        let skill = ContextSkill(name: "review", displayName: "Review")
        let file = PromptAttachment(name: "note.pdf", type: "document", mimeType: "application/pdf", bytes: DemoFile.pdf.bytes)
        _ = try await session.send("Focus on " + ContextMentions.mention(skill), runID: id, attachments: [file], contextSkills: [skill], contextScope: scope, steering: true)
        try await eventually { session.pendingMessage == nil }
        #expect(!session.transcript.isFollowing)
        #expect(session.transcript.page?.turns.map(\.id) == [turn.id])
        await session.loadHistory(direction: "latest")
        let steer = try #require(session.transcript.rows.last { $0.kind == .prompt })
        #expect(steer.text == "Focus on $review" && steer.contextSkills == [skill] && steer.media.map(\.name) == [file.name])
        let descriptor = try await session.describeAttachment(try #require(steer.media.first))
        #expect(try await session.downloadAttachment(descriptor) == DemoFile.pdf.bytes)
        try await session.stop(id)
        try await eventually { session.conversations.first { $0.id == id }?.isActive == false }
        await #expect(throws: MainsError.steerTurnEnded) { try await session.send("Keep this draft", runID: id, steering: true) }
        await session.loadHistory(direction: "refresh")
        #expect(session.transcript.rows.filter { $0.kind == .prompt }.count == 2)
    }

    @Test @MainActor func attachmentOnlyDemoMessagesKeepOnePromptAndDownloadableFiles() async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(1), streamDelay: .milliseconds(1))
        let session = BackendSession(storage: MemoryStorage(), makeTransport: { _ in DemoTransport(backend: backend) })
        await session.restore(); session.setActive(true); try session.startDemo()
        defer { session.exitDemo(); backend.shutdown() }
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        await session.selectConversation(DemoBackend.tourID)
        let sampleImage = try #require(session.transcript.rows.flatMap(\.media).first { $0.image })
        let image = try await session.readImage(sampleImage)
        let imageBytes = try #require(image.data)
        let photo = PromptAttachment(name: "photo.png", type: "image", mimeType: image.mime, bytes: imageBytes)
        let pdf = PromptAttachment(name: "document.pdf", type: "document", mimeType: "application/pdf", bytes: DemoFile.pdf.bytes)

        let id = try await session.send("", spaceID: "codex", workspaceID: session.homeTargets["codex"]?.workspaceID, attachments: [photo])
        await session.selectConversation(id)
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == id }?.isActive == false }
        let first = try #require(session.transcript.rows.first { $0.kind == .prompt })
        #expect(first.text.isEmpty && first.media.map(\.name) == [photo.name])
        #expect(try await session.readImage(try #require(first.media.first)).data == imageBytes)

        _ = try await session.send(" \n\t", runID: id, attachments: [pdf])
        try await eventually { session.pendingMessage == nil && session.conversations.first { $0.id == id }?.isActive == false }
        let prompts = session.transcript.rows.filter { $0.kind == .prompt }
        #expect(prompts.count == 2 && prompts.allSatisfy { $0.text.isEmpty && $0.pendingAttachments.isEmpty })
        #expect(prompts.flatMap(\.media).map(\.name) == [photo.name, pdf.name])
        let file = try await session.describeAttachment(try #require(prompts.last?.media.first))
        #expect(try await session.downloadAttachment(file) == DemoFile.pdf.bytes)
        await #expect(throws: MainsError.self) { try await session.send(" \n\t", runID: id) }
        await #expect(throws: MainsError.self) { try await session.send("", spaceID: "codex", workspaceID: session.homeTargets["codex"]?.workspaceID) }
    }

    @Test @MainActor func subagentReplayUsesRealHistoryAndTransitionsWithoutLeakingChildMessages() async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(1), streamDelay: .milliseconds(1))
        let transport = DemoTransport(backend: backend)
        try transport.open(endpoint: DemoBackend.endpoint, token: "")
        defer { transport.close(); backend.shutdown() }
        var transcript = Transcript(), runID = "", states: [[SubagentState]] = [], errors: [String] = []
        transport.onEvent = { channel, payload in
            guard payload["runId"].string == runID else { return }
            if channel == "runs:ephemeralEvent" { transcript.receive(payload) }
            if channel == "runs:eventPersisted" {
                do {
                    let page = try backend.invoke("runs:getHistory", args: [self.historyRequest(runID)]).decode(HistoryPage.self)
                    transcript.replace(page)
                    if !transcript.subagents.isEmpty { states.append(transcript.subagents.map(\.state)) }
                } catch { errors.append(error.localizedDescription) }
            }
        }
        let result = try await transport.invoke("runs:execute", args: [try startPayload(backend, text: DemoBackend.subagentsPrompt)], commandId: "agents-demo")
        runID = try #require(result["runId"].string)
        try await eventually { (try? backend.invoke("runs:getById", args: [.string(runID)]))?["status"].string == "succeeded" }
        #expect(errors.isEmpty && states.contains { $0 == [.running, .running] })
        #expect(states.contains { $0.contains(.done) && $0.contains(.running) })
        #expect(transcript.subagents.count == 2 && transcript.subagents.allSatisfy { $0.state == .done })
        #expect(transcript.rows.filter { $0.kind == .subagents }.count == 1)
        #expect(transcript.rows.allSatisfy { !$0.text.contains("## Security review") && !$0.text.contains("## Test review") })
        for agent in transcript.subagents {
            let flow = try #require(transcript.subagentFlow(for: agent))
            #expect(flow.rows.contains { $0.kind == .tool } && flow.rows.contains { $0.kind == .response })
        }
    }

    @Test @MainActor func retiredCopilotHistoryRemainsReadableWithoutProviderActions() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true); try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }
        let run = try #require(session.conversations.first { $0.providerId == "copilot_cli" })
        #expect(Provider.name(run.providerId) == "GitHub Copilot")
        #expect(run.isReadOnly && !run.canFork)
        #expect(!session.canManageConversation(run.id, action: .delete))
        #expect(!MobileProvider.selectable.contains(.copilot))
        #expect(!session.spaces.contains { $0.providerId == run.providerId })
        #expect(Experience.modes(for: run.providerId).isEmpty)
        await session.selectConversation(run.id)
        try await eventually { session.viewingRunID == run.id && session.transcript.page != nil }
        await session.loadModels(run.providerId)
        #expect(session.models[run.providerId] == nil && session.modelErrors[run.providerId] == nil)
        await #expect(throws: MainsError.self) { try await session.send("New reply", runID: run.id) }
        let settings = try #require(session.settings(forRunID: run.id))
        await #expect(throws: MainsError.self) { try await session.updateConversationSettings(settings, runID: run.id) }
    }

    @Test @MainActor func offlineDemoUsesNormalSessionCataloguesAndIsolatedStorage() async throws {
        let storage = MemoryStorage()
        storage.snapshot = CachedSnapshot(backendID: "keep-real-cache", conversations: [], spaces: [], workspaces: [])
        storage.grantConsent(backendID: "real-computer", providerID: "codex")
        let originalConsent = storage.consents
        let session = BackendSession(storage: storage)
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }
        #expect(session.isDemo && storage.demoEnabled && storage.pairing == nil)
        #expect(session.spaces.count == 4 && session.selectedSpaceID == "codex")
        #expect(session.homeTargets["codex"]?.workspaceID != nil)
        #expect(session.conversations.contains { $0.id == DemoBackend.tourID })
        for provider in session.spaces.map(\.providerId) {
            await session.loadModels(provider)
            #expect(session.models[provider]?.isEmpty == false)
            #expect(session.modelErrors[provider] == nil)
        }
        let permissions = try await session.codexPermissions(workspaceID: session.homeTargets["codex"]?.workspaceID)
        #expect(permissions.choices(current: "workspace-write").count == 3)
        session.setOnline(true); session.setOnline(false)
        #expect(session.isConnected, "Network changes do not reconnect a local demo.")
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        #expect(session.hasConsent(providerID: "codex"))
        #expect(storage.consents == originalConsent)
        #expect(storage.snapshot?.backendID == "keep-real-cache")
        try session.setSpaceMode("work", spaceID: "codex")
        #expect(session.selectedSpace?.mode == "work")
        try session.setSpaceMode("developer", spaceID: "codex")
        session.exitDemo()
        #expect(!session.isDemo && session.pairing == nil && !storage.demoEnabled)
        #expect(storage.consents == originalConsent && storage.snapshot?.backendID == "keep-real-cache")
    }

    @Test @MainActor func activitySamplesUseTheNormalDecisionAndQueueWhileOffline() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }

        let approvalID = DemoBackend.activityApprovalRunID
        let queueID = DemoBackend.activityQueueRunID
        await session.refreshWorkInbox()
        let groups = session.workInbox.groups(live: session.workInboxIsCurrent)
        #expect(groups.needsYou.map(\.id) == [approvalID])
        #expect(groups.running.map(\.id) == [queueID])
        #expect(session.viewingRunID == nil)

        await session.selectConversation(approvalID)
        let approval = try #require(session.pendingApprovals.first)
        try await session.respondToApproval(approval, approved: true)
        try await eventually { session.conversations.first { $0.id == approvalID }?.status == "succeeded" }
        #expect(session.pendingApprovals.isEmpty)
        #expect(session.transcript.rows.contains { $0.text == "Sample command approved. No command was executed." })
        await session.refreshWorkInbox()
        let updated = session.workInbox.groups(live: session.workInboxIsCurrent)
        #expect(updated.needsYou.isEmpty && updated.finished.contains { $0.id == approvalID })
        #expect(updated.running.map(\.id) == [queueID])

        await session.selectConversation(queueID)
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        let followUp = "Include a note about Atlas"
        session.draft(for: queueID).text = followUp
        try session.submitQueuedDraft(queueID)
        let queue = session.messageQueue(for: queueID)
        #expect(queue.messages.first?.input.text == followUp)
        #expect(!session.transcript.rows.contains { $0.text == followUp })
        try await eventually({
            queue.messages.isEmpty && session.conversations.first { $0.id == queueID }?.status == "succeeded" &&
                session.transcript.rows.contains { $0.kind == .prompt && $0.text == followUp }
        }, seconds: 15)
        #expect(session.transcript.rows.filter { $0.kind == .prompt && $0.text == followUp }.count == 1)
        #expect(storage.pairing == nil && storage.snapshot == nil && storage.consents.isEmpty)
    }

    @Test @MainActor func launchBriefSavesTheWorkOutputToItsAtlasProjectOffline() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }

        let project = try #require(session.collections.first { $0.name == "Work" })
        let runID = DemoBackend.launchBriefRunID
        let run = try #require(session.conversations.first { $0.id == runID })
        #expect(run.mode == "work" && run.status == "succeeded" && run.collectionId == project.id)
        await session.selectConversation(runID)
        let media = try #require(session.transcript.rows.flatMap(\.media).first)
        let output = try #require(try await session.listOutputs(runID).items.first)
        #expect(media.name == output.name && media.source == .artifact(output.artifactId))
        #expect(output.name == "iphone-launch-brief.pdf" && output.previewType == "pdf")
        let bytes = try await session.downloadOutput(output)
        #expect(bytes == (try DemoFile.launchBrief()).bytes)

        let source = AtlasSaveSource.output(output)
        let owner = session.ownership
        #expect(try await session.atlasSaveStatus(source, owner: owner) == false)
        var wrongRun = source; wrongRun.runId = DemoBackend.tourID
        await #expect(throws: MainsError.self) { try await session.atlasSaveStatus(wrongRun, owner: owner) }
        var query = AtlasQuery(); query.collectionID = project.id; query.scope = "saved"
        #expect(try await session.atlasLibrary(query).items.allSatisfy { $0.title != output.name })

        let saved = try await session.saveAtlasFile(source, owner: owner)
        #expect(try await session.atlasSaveStatus(source, owner: owner) == true)
        #expect(try await session.saveAtlasFile(source, owner: owner).id == saved.id)
        let entries = try await session.atlasLibrary(query).items.filter { $0.sourceRunId == runID }
        let entry = try #require(entries.first)
        #expect(entries.count == 1 && entry.savedIdentity == saved.id && entry.collectionId == project.id)
        let file = try await session.describeAtlasFile(try #require(entry.file))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        try await session.downloadAtlasFile(file, owner: owner, to: url)
        #expect(try Data(contentsOf: url) == bytes)
    }

    @Test @MainActor func releaseMateHasAChatAndPreviewsItsChecklistOffline() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }

        let directory = try await session.loadMates()
        let mate = try #require(directory.mates.first)
        #expect(session.supportsMates && mate.ready && mate.id == DemoBackend.mateID)
        #expect(directory.teams.contains { $0.id == mate.teamId })
        #expect(try await session.loadMates(mateID: mate.id).mates.first?.details?.instructions.isEmpty == false)
        let chats = try await session.loadMateChats(mate.id)
        #expect(chats.map(\.id) == [DemoBackend.mateChatID])

        await session.selectConversation(DemoBackend.mateChatID)
        let document = try #require(session.transcript.rows.flatMap(\.media).first)
        let output = try #require(try await session.listOutputs(DemoBackend.mateChatID).items.first)
        #expect(document.source == .artifact(output.artifactId) && document.name == "release-checklist.md")
        #expect(try await session.downloadOutput(output) == DemoFile.releaseChecklist.bytes)

        let prompt = "Summarize the release checks"
        await #expect(throws: MainsError.self) { try await session.send(prompt, mate: mate) }
        session.grantConsent(providerID: mate.providerId, backendID: DemoBackend.backendID)
        let runID = try await session.send(prompt, mate: mate)
        await session.selectConversation(runID)
        try await eventually {
            session.conversations.first { $0.id == runID }?.status == "succeeded" &&
                session.transcript.rows.contains { $0.text.contains("Sample release review") }
        }
        #expect(session.conversations.first { $0.id == runID }?.assistantId == mate.id)
        #expect(try await session.loadMateChats(mate.id).map(\.id) == [runID, DemoBackend.mateChatID])
        #expect(storage.pairing == nil && storage.snapshot == nil && storage.consents.isEmpty)
    }

    @Test @MainActor func demoMateCreationKeepsTheApprovedProfileAndFirstChatInMemory() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }

        let space = try #require(session.mateSpaces.first { $0.providerId == "claude_code" })
        await session.loadModels(space.providerId)
        let model = try #require(session.models[space.providerId]?.first)
        let directory = try await session.loadMates()
        let team = try #require(directory.teams.first)
        let avatar = MateAvatar(shape: "terminal-amber", color: "amber")
        let id = try await session.createMate(name: "Release Planner", space: space, model: model.id,
                                              effort: "high", teamID: team.id, avatar: avatar)
        let created = try #require(try await session.loadMates(mateID: id).mates.first)
        #expect(created.needsSetup && created.avatar == avatar && created.teamId == team.id)
        #expect(created.providerId == space.providerId && created.model == model.id)
        await #expect(throws: MainsError.self) { try await session.send("Prepare the release", mate: created) }
        try await session.answerMateSetup(id, step: 0, answer: "Help plan iPhone releases")
        let candidate = try #require(try await session.loadMates(mateID: id).mates.first)
        let setup = try #require(candidate.welcome?.question?.profileSetup)
        let draft = try #require(setup.draft)
        #expect(setup.turns.map(\.answer) == ["Help plan iPhone releases"] && draft.description == "Help plan iPhone releases")
        let approved = MateProfile(description: "Plans iPhone releases", instructions: draft.instructions + "\nCheck the release notes.")
        try await session.saveMateSetup(id, profile: approved)

        let ready = try #require(try await session.loadMates(mateID: id).mates.first)
        #expect(ready.ready && ready.description == approved.description && ready.details?.instructions == approved.instructions)
        #expect(ready.details?.effort == "high" && ready.welcome?.question?.profileSetup?.saved == true)
        session.grantConsent(providerID: ready.providerId, backendID: DemoBackend.backendID)
        let runID = try await session.send("Prepare the release", mate: ready, useMateWelcome: true)
        #expect(runID == ready.welcome?.runId)
        await session.selectConversation(runID)
        try await eventually { session.transcript.rows.contains { $0.text.contains(approved.description) } }
        #expect(session.conversations.first { $0.id == runID }?.assistantId == id)
        let chats = try await session.loadMateChats(id)
        let current = try #require(try await session.loadMates(mateID: id).mates.first)
        #expect(current.welcome == nil && chats.map(\.id) == [runID] && chats.allSatisfy { current.showsChat($0) })
        #expect(storage.pairing == nil && storage.snapshot == nil && storage.consents.isEmpty)

        session.exitDemo()
        try session.startDemo()
        try await eventually { session.isConnected }
        #expect(try await session.loadMates().mates.map(\.id) == [DemoBackend.mateID])
        #expect(session.conversations.allSatisfy { $0.id != runID })
    }

    @Test @MainActor func demoMateAssignmentsFinishAndPublishTheirOutputOffline() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setOnline(false); session.setActive(true)
        try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }

        let mateID = DemoBackend.mateID
        let title = "Review the release"
        let brief = "Prepare an iPhone release handoff."
        let assignment = MateChange.assign(title: title, prompt: brief)
        let initial = try await session.loadMateTasks(mateID, offset: 0)
        #expect(session.supportsMateAssignments && initial.items.isEmpty)
        await #expect(throws: MateConsentRequired.self) { try await session.manageMate(mateID, change: assignment) }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        try await session.manageMate(mateID, change: assignment)

        let list = try await session.loadMateTasks(mateID, offset: 0)
        let task = try #require(list.items.first)
        let runID = try #require(task.workerRunId)
        #expect(list.activeCount == 1 && task.status == "running" && task.assignee?.id == mateID)
        #expect(try await session.listOutputs(runID).items.isEmpty)
        await session.selectConversation(runID)
        try await eventually { session.conversations.first { $0.id == runID }?.status == "succeeded" }
        let finished = try await session.readMateTask(task.id, mateID: mateID)
        #expect(finished.status == "completed" && finished.brief == brief && finished.result != nil)
        #expect(try await session.loadMateTasks(mateID, offset: 0).activeCount == 0)
        let output = try #require(try await session.listOutputs(runID).items.first)
        #expect(output.name == "mate-assignment-report.md")
        #expect(try await session.downloadOutput(output) == DemoFile.assignmentReport(title: title, brief: brief).bytes)
        await session.loadHistory(direction: "refresh")
        #expect(session.transcript.rows.flatMap(\.media).contains { $0.source == .artifact(output.artifactId) })

        try await session.manageMate(mateID, change: .assign(title: "Cancel this task", prompt: "Start a second handoff."))
        let toCancel = try #require(try await session.loadMateTasks(mateID, offset: 0).items.first)
        try await session.manageMate(mateID, change: .cancelTask(toCancel.id))
        #expect(try await session.readMateTask(toCancel.id, mateID: mateID).status == "canceled")
        #expect(try await session.listOutputs(try #require(toCancel.workerRunId)).items.isEmpty)
        #expect(storage.pairing == nil && storage.snapshot == nil && storage.consents.isEmpty)
    }

    @Test @MainActor func replayAcknowledgesStreamsAndDeduplicatesCommands() async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(1), streamDelay: .milliseconds(1))
        let transport = DemoTransport(backend: backend)
        try transport.open(endpoint: DemoBackend.endpoint, token: "")
        defer { transport.close(); backend.shutdown() }
        var transcript = Transcript(), runID = "", errors: [String] = []
        transport.onEvent = { channel, payload in
            if channel == "runs:ephemeralEvent" { transcript.receive(payload) }
            if channel == "runs:eventPersisted", !runID.isEmpty {
                do {
                    let page = try backend.invoke("runs:getHistory", args: [self.historyRequest(runID)]).decode(HistoryPage.self)
                    transcript.replace(page)
                } catch { errors.append(error.localizedDescription) }
            }
        }
        let args = [try startPayload(backend, text: "Review this workspace")]
        let first = try await transport.invoke("runs:execute", args: args, commandId: "same-command")
        runID = try #require(first["runId"].string)
        let second = try await transport.invoke("runs:execute", args: args, commandId: "same-command")
        #expect(first == second)
        try await eventually {
            (try? backend.invoke("runs:getById", args: [.string(runID)]))?["status"].string == "succeeded"
        }
        let page = try backend.invoke("runs:getHistory", args: [historyRequest(runID)]).decode(HistoryPage.self)
        transcript.replace(page)
        #expect(errors.isEmpty)
        #expect(page.artifacts.filter { $0.kind == "user-prompt" }.count == 1)
        #expect(page.artifacts.filter { $0.kind == "report" }.allSatisfy { $0.metadata?["streamId"].string != nil })
        #expect(transcript.rows.filter { $0.kind == .response }.count == 2)
        #expect(Set(transcript.rows.map(\.id)).count == transcript.rows.count)
        #expect(transcript.rows.allSatisfy { !$0.live })
        #expect(page.toolCalls.count == 2)
        #expect(throws: MainsError.self) {
            try backend.invoke("runs:execute", args: [try startPayload(backend, text: "Different command")], commandID: "same-command")
        }
    }

    @Test @MainActor func demoFilesUseRealImageAndChunkedDocumentPaths() async throws {
        let session = BackendSession(storage: MemoryStorage())
        await session.restore(); session.setActive(true); session.setOnline(false); try session.startDemo()
        defer { session.exitDemo() }
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        await session.selectConversation(DemoBackend.tourID)
        #expect(session.historyError == nil)
        let imageMedia = try #require(session.transcript.rows.flatMap(\.media).first { $0.image })
        let image = try await session.readImage(imageMedia)
        let imageBytes = try #require(image.data)
        #expect(imageBytes.count > 0)
        let pdfMedia = try #require(session.transcript.rows.flatMap(\.media).first { $0.name == "demo-report.pdf" && $0.source == .attachment(DemoBackend.pdfAttachmentID) })
        let pdf = try await session.describeAttachment(pdfMedia)
        let pdfBytes = try await session.downloadAttachment(pdf)
        #expect(pdfBytes == DemoFile.pdf.bytes && pdfBytes.starts(with: Data("%PDF-".utf8)))
        let outputs = try await session.listOutputs(DemoBackend.tourID)
        #expect(outputs.items.count == 2)
        #expect(try await session.hasOutputs(DemoBackend.tourID))
        let notes = try #require(outputs.items.first { $0.name == "demo-notes.md" })
        #expect(String(decoding: try await session.downloadOutput(notes), as: UTF8.self).hasPrefix("# Mains demo notes"))

        var largePDF = DemoFile.pdf.bytes
        largePDF.append(Data(repeating: 32, count: 160_000))
        let id = try await session.send("Look at these demo attachments", spaceID: "codex",
            workspaceID: session.homeTargets["codex"]?.workspaceID, attachments: [
                PromptAttachment(name: "sample.jpg", type: "image", mimeType: image.mime, bytes: imageBytes),
                PromptAttachment(name: "sample.pdf", type: "document", mimeType: "application/pdf", bytes: largePDF),
            ])
        await session.selectConversation(id)
        let media = session.transcript.rows.flatMap(\.media)
        #expect(try await !session.hasOutputs(id), "Prompt attachments are not generated outputs.")
        let importedImage = try #require(media.first { $0.name == "sample.jpg" })
        let importedPDF = try #require(media.first { $0.name == "sample.pdf" })
        #expect(try await session.readImage(importedImage).data == imageBytes)
        let importedFile = try await session.describeAttachment(importedPDF)
        #expect(try await session.downloadAttachment(importedFile) == largePDF)
        try await eventually { session.conversations.first { $0.id == id }?.isActive == true }
        try await session.stop(id)
        try await eventually { session.conversations.first { $0.id == id }?.status == "canceled" }
        #expect(try await !session.hasOutputs(id))
    }

    @Test @MainActor func backgroundPausesReplayAndOldConnectionsCannotDetachTheNewOne() async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(2), streamDelay: .milliseconds(3))
        let old = DemoTransport(backend: backend)
        try old.open(endpoint: DemoBackend.endpoint, token: "")
        var events = 0
        old.onEvent = { _, _ in events += 1 }
        let result = try await old.invoke("runs:execute", args: [try startPayload(backend, text: "Investigate the issue")], commandId: "pause-command")
        let id = try #require(result["runId"].string)
        try await eventually { events > 3 }
        old.close()
        let paused = events
        try await Task.sleep(for: .milliseconds(30))
        #expect(events == paused)
        #expect(try backend.invoke("runs:getById", args: [.string(id)])["status"].string == "running")
        let next = DemoTransport(backend: backend)
        next.onEvent = { _, _ in events += 1 }
        try next.open(endpoint: DemoBackend.endpoint, token: "")
        old.close()
        defer { next.close(); backend.shutdown() }
        try await eventually {
            (try? backend.invoke("runs:getById", args: [.string(id)]))?["status"].string == "succeeded"
        }
        #expect(events > paused)
        let page = try backend.invoke("runs:getHistory", args: [historyRequest(id)]).decode(HistoryPage.self)
        #expect(page.artifacts.filter { $0.kind == "user-prompt" }.count == 1)
    }

    @Test @MainActor func historyPagesRetainOverlapAndStayBoundedLikeDesktop() async throws {
        let backend = try DemoBackend(stepDelay: .milliseconds(1), streamDelay: .milliseconds(1))
        let transport = DemoTransport(backend: backend)
        try transport.open(endpoint: DemoBackend.endpoint, token: "")
        defer { transport.close(); backend.shutdown() }
        let result = try await transport.invoke("runs:execute", args: [try startPayload(backend, text: "Demo message 1")], commandId: "history-1")
        let id = try #require(result["runId"].string)
        for index in 1...13 {
            if index > 1 {
                _ = try await transport.invoke("runs:continue", args: [.object(["runId": .string(id), "message": .string("Demo message \(index)")])], commandId: "history-\(index)")
            }
            try await eventually {
                (try? backend.invoke("runs:getById", args: [.string(id)]))?["status"].string == "succeeded"
            }
        }
        let latest = try backend.invoke("runs:getHistory", args: [historyRequest(id)]).decode(HistoryPage.self)
        #expect(latest.hasOlder && !latest.hasNewer)
        #expect(latest.artifacts.filter { $0.kind == "user-prompt" }.count == 3)
        var olderRequest = historyRequest(id).objectValue
        olderRequest["direction"] = .string("older"); olderRequest["cursor"] = try .encode(#require(latest.start))
        var older = try backend.invoke("runs:getHistory", args: [.object(olderRequest)]).decode(HistoryPage.self)
        let latestIDs = Set(latest.artifacts.map(\.id))
        #expect(latestIDs.isSubset(of: Set(older.artifacts.map(\.id))))
        for _ in 0..<2 {
            olderRequest["cursor"] = try .encode(#require(older.start))
            older = try backend.invoke("runs:getHistory", args: [.object(olderRequest)]).decode(HistoryPage.self)
            #expect(older.artifacts.filter { $0.kind == "user-prompt" }.count <= 9)
        }
        #expect(older.hasOlder && older.hasNewer)
        var frozenRequest = historyRequest(id).objectValue
        frozenRequest["direction"] = .string("refresh")
        frozenRequest["cursor"] = try .encode(#require(older.start)); frozenRequest["end"] = try .encode(#require(older.end))
        #expect(try backend.invoke("runs:getHistory", args: [.object(frozenRequest)]).decode(HistoryPage.self) == older)
        var newerRequest = historyRequest(id).objectValue
        newerRequest["direction"] = .string("newer"); newerRequest["cursor"] = try .encode(#require(older.end))
        let newer = try backend.invoke("runs:getHistory", args: [.object(newerRequest)]).decode(HistoryPage.self)
        #expect(!newer.hasNewer)
        #expect(latestIDs.isSubset(of: Set(newer.artifacts.map(\.id))))
        #expect(newer.artifacts.filter { $0.kind == "user-prompt" }.count == 9)
    }

    @Test @MainActor func restoreStartsFreshDemoAndExitFencesItsPendingWork() async throws {
        let storage = MemoryStorage()
        let first = BackendSession(storage: storage)
        await first.restore(); first.setActive(true); try first.startDemo()
        try await eventually { first.isConnected }
        first.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        let id = try await first.send("A temporary demo prompt", spaceID: "codex", workspaceID: first.homeTargets["codex"]?.workspaceID)
        first.setActive(false)
        #expect(first.connection == .suspended)
        #expect(storage.pairing == nil && storage.snapshot == nil)
        let restored = BackendSession(storage: storage)
        restored.setOnline(false); await restored.restore(); restored.setActive(true)
        defer { first.exitDemo(); restored.exitDemo() }
        try await eventually { restored.isConnected }
        #expect(restored.isDemo && restored.conversations.allSatisfy { $0.id != id })
        #expect(!restored.hasConsent(providerID: "codex"))
        await restored.selectConversation(DemoBackend.tourID)
        let owner = restored.ownership
        restored.exitDemo()
        try await Task.sleep(for: .milliseconds(80))
        #expect(restored.ownership != owner && restored.conversations.isEmpty && restored.transcript.rows.isEmpty)
        #expect(restored.pairing == nil && !storage.demoEnabled && !restored.isDemo)
    }

    @Test @MainActor func demoCannotReplaceASavedRealComputer() throws {
        let storage = MemoryStorage()
        let real = PairedBackend(descriptor: BackendDescriptor(backendId: "real", name: "Real Mac", appVersion: "1",
            protocolVersion: Wire.protocolVersion, capabilities: [], serverTime: ""), endpoints: [URL(string: "https://example.invalid")!],
            deviceId: "real-device", deviceToken: "real-test-token")
        storage.pairing = real
        let session = BackendSession(storage: storage)
        #expect(throws: MainsError.self) { try session.startDemo() }
        #expect(storage.pairing == real && !storage.demoEnabled && !session.isDemo)
    }

    @MainActor private func startPayload(_ backend: DemoBackend, text: String) throws -> JSONValue {
        .object(["accountId": .string("demo-account"), "spaceId": .string("codex"), "providerId": .string("codex"),
                 "workspaceId": backend.defaultWorkspaceID.map(JSONValue.string) ?? .null, "goal": .string(text)])
    }
    @MainActor private func historyRequest(_ id: String) -> JSONValue {
        .object(["runId": .string(id), "direction": .string("latest"), "profile": .string("mobile"), "deferToolOutput": .bool(true)])
    }
}

// Serialized with the live fixture tests: a real pairing must commit before
// retiring the local demo, and a refused pairing must leave the demo usable.
extension SessionIntegrationTests {
    @Test @MainActor func realPairingReplacesDemoOnlyAfterCredentialsAreSaved() async throws {
        let storage = MemoryStorage()
        let session = BackendSession(storage: storage)
        await session.restore(); session.setActive(true); try session.startDemo()
        defer { session.setActive(false) }
        try await eventually { session.isConnected }
        session.grantConsent(providerID: "codex", backendID: DemoBackend.backendID)
        let oldRun = try await session.send("A demo message before pairing", spaceID: "codex", workspaceID: session.homeTargets["codex"]?.workspaceID)
        let endpoint = ProcessInfo.processInfo.environment["MAINS_TEST_BACKEND"]!
        let encoded = endpoint.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        do {
            try await session.pair(PairingLink("mains://pair#code=expired&endpoint=\(encoded)"), deviceName: "Test iPhone")
            Issue.record("An expired real pairing must be refused.")
        } catch {
            #expect(session.isDemo && storage.demoEnabled && storage.pairing == nil)
        }
        try await session.pair(PairingLink("mains://pair#code=ios-test&endpoint=\(encoded)"), deviceName: "Test iPhone")
        try await eventually { session.isConnected && session.conversations.contains { $0.id == "fixture-run" } }
        #expect(!session.isDemo && !storage.demoEnabled && storage.pairing?.descriptor.backendId == "ios-fixture")
        #expect(!session.hasConsent(providerID: "codex"))
        try await Task.sleep(for: .milliseconds(500))
        #expect(session.conversations.allSatisfy { $0.id != oldRun && $0.id != DemoBackend.tourID })
        session.exitDemo() // A stale demo action must not affect a real computer.
        #expect(session.pairing?.descriptor.backendId == "ios-fixture")
    }
}

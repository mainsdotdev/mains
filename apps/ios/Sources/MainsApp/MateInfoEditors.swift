import SwiftUI

struct MateRecordView<Record, Content: View>: View {
    let session: BackendSession
    let title: String
    var reloadOnChange = false
    var dismissWithCheckmark = false
    let load: () async throws -> Record
    @ViewBuilder let content: (Record) -> Content

    @State private var record: Record?
    @State private var error: String?
    @State private var retry = 0

    var body: some View {
        NavigationStack {
            Group {
                if let record {
                    content(record)
                } else {
                    Group {
                        if !session.isConnected {
                            DisconnectedState(message: "Connect to your computer to load this information.").centered
                        } else if let error {
                            EmptyStateView(artwork: .mates, title: "\(title) unavailable", description: Text(error)) {
                                Button("Try Again") { retry += 1 }
                            }.centered
                        } else {
                            ContentSkeleton(label: "Loading \(title)…", layout: .fields)
                                .frame(maxHeight: .infinity, alignment: .top)
                        }
                    }
                    .expandedNavigationTitle(title)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { MateRecordDoneButton(checkmark: dismissWithCheckmark) }
                    }
                }
            }
        }
        .task(id: "\(session.ownership):\(session.isConnected):\(reloadOnChange ? session.matesRevision : 0):\(retry)") {
            guard session.isConnected, record == nil || reloadOnChange else { return }
            let owner = session.ownership
            let revision = session.matesRevision
            do {
                let current = try await load()
                guard !Task.isCancelled, owner == session.ownership, !reloadOnChange || revision == session.matesRevision else { return }
                record = current
                error = nil
            } catch {
                guard !Task.isCancelled, owner == session.ownership, !reloadOnChange || revision == session.matesRevision else { return }
                record = nil
                self.error = error.localizedDescription
            }
        }
    }
}

private struct MateRecordDoneButton: View {
    let checkmark: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if checkmark {
            Button("Done", systemImage: "checkmark") { dismiss() }
                .labelStyle(.iconOnly)
                .accessibilityIdentifier("closeMateAssignment")
        } else {
            Button("Done") { dismiss() }
        }
    }
}

private struct MateEditorForm<Content: View>: View {
    let session: BackendSession
    let mateID: String
    let title: String
    var submit = "Save"
    var editable = true
    let change: MateChange?
    var delete: MateChange? = nil
    var avatarBackdrop: MateAvatar? = nil
    var dismissFocus: (() -> Void)? = nil
    @ViewBuilder let content: () -> Content

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var submitting = false
    @State private var checking = false
    @State private var confirmDelete = false
    @State private var error: String?
    @State private var consentRequest: MateConsentRequest?

    private var canWrite: Bool {
        let supported = (change ?? delete).map(session.supportsMateChange) ?? session.supportsMateInfo
        return editable && !submitting && consentRequest == nil && session.isConnected && supported && !session.mateCommandPending
    }

    var body: some View {
        Group {
            if let avatarBackdrop {
                ZStack {
                    MateAvatarBackdrop(avatar: avatarBackdrop)
                    GeometryReader { viewport in
                        ScrollViewReader { scroll in
                            ScrollView {
                                VStack(spacing: 20) {
                                    content().disabled(submitting || checking)
                                    feedback.id("mateEditorFeedback")
                                }
                                .padding(.vertical, 16)
                                .frame(maxWidth: 560)
                                .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .top)
                                .background(alignment: .center) {
                                    KeyboardDismissBackground(dismissFocus: dismissFocus)
                                }
                            }
                            .scrollDismissesKeyboard(.interactively)
                            .navigationHeaderFade(
                                background: MateAvatarBackdrop.headerFill(for: avatarBackdrop, in: colorScheme),
                                coversSafeAreaAtRest: false
                            )
                            .onChange(of: error) { _, message in
                                if message != nil { scroll.scrollTo("mateEditorFeedback", anchor: .bottom) }
                            }
                        }
                    }
                }
                .mateCreationChrome(title, extendsBackdrop: true)
            } else {
                Form { formRows }
                    .expandedNavigationTitle(title)
            }
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(editable ? "Cancel" : "Done") { dismiss() }.disabled(submitting)
            }
            if editable {
                ToolbarItem(placement: .confirmationAction) {
                    Button(submit) { if let change { send(change) } }.disabled(change == nil || !canWrite)
                }
            }
        }
        .interactiveDismissDisabled(submitting)
        .mateConsentSheet($consentRequest, session: session) { send($0) }
        .confirmationDialog("Delete this memory?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Memory", role: .destructive) { if let delete { send(delete) } }
        }
    }

    @ViewBuilder private var formRows: some View {
        content().disabled(submitting || checking)
        feedback
        if editable, delete != nil {
            Section {
                Button("Delete Memory", role: .destructive) { confirmDelete = true }.disabled(!canWrite)
            }
        }
    }

    @ViewBuilder private var feedback: some View {
        if let error {
            Section { Text(error).foregroundStyle(.secondary) }
        }
        if checking && session.mateCommandUncertain {
            Section {
                Button("Check Mate change", systemImage: "arrow.clockwise") { send(nil) }
                    .disabled(!session.isConnected || submitting)
            }
        }
    }

    private func send(_ change: MateChange?) {
        let owner = session.ownership
        Task {
            guard !submitting, consentRequest == nil, owner == session.ownership else { return }
            if change != nil {
                guard editable else { return }
            } else {
                guard checking, session.mateCommandUncertain, session.isConnected else { return }
            }
            submitting = true
            defer { submitting = false }
            error = nil
            do {
                if let change { try await session.manageMate(mateID, change: change) }
                else { try await session.checkMateCommand() }
                if owner == session.ownership { dismiss() }
            } catch let requirement as MateConsentRequired {
                if let change, owner == session.ownership {
                    consentRequest = MateConsentRequest(requirement: requirement, change: change)
                }
            } catch {
                if owner == session.ownership {
                    checking = session.mateCommandUncertain
                    self.error = error.localizedDescription
                }
            }
        }
    }
}

struct MateTeamSelection {
    var id: String?
    private var created: [MateTeam] = []

    init(id: String? = nil) { self.id = id }

    func choices(in teams: [MateTeam]) -> [MateTeam] {
        teams + created.filter { team in !teams.contains { $0.id == team.id } }
    }

    mutating func select(_ team: MateTeam) {
        created.removeAll { $0.id == team.id }
        created.append(team)
        id = team.id
    }
}

struct MateTeamPicker<MenuLabel: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let teams: [MateTeam]
    @Binding var selection: MateTeamSelection
    let openEditor: () -> Void
    @ViewBuilder let label: (String) -> MenuLabel

    var body: some View {
        let choices = selection.choices(in: teams)
        let name = selection.id.map { id in choices.first { $0.id == id }?.name ?? "Unavailable team" } ?? "No team"
        Menu {
            option("No team", id: nil)
            ForEach(choices) { team in option(team.name, id: team.id) }
            if session.supportsMateTeamCreation || session.pendingMateTeamName != nil {
                Divider()
                Button("New Team", systemImage: "plus", action: openEditor)
                    .disabled(session.mateCommandPending && !(session.mateCommandUncertain && session.pendingMateTeamName != nil))
                    .accessibilityIdentifier("newMateTeam")
            }
        } label: {
            label(name)
        }
        .accessibilityLabel("Team")
        .accessibilityValue(name)
        .accessibilityIdentifier("mateTeamPicker")
        .disabled(choices.isEmpty && selection.id == nil && !session.supportsMateTeamCreation && session.pendingMateTeamName == nil)
    }

    private func option(_ name: String, id: String?) -> some View {
        Button { selection.id = id } label: {
            if selection.id == id { Label(name, systemImage: "checkmark") }
            else { Text(name) }
        }
    }
}

struct MateTeamEditor: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let select: (MateTeam) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var enteringName: Bool
    @State private var name = ""
    @State private var sending = false
    @State private var error: String?

    private var checking: Bool { session.mateCommandUncertain && session.pendingMateTeamName != nil }
    private var canSubmit: Bool {
        guard session.isConnected, !sending else { return false }
        return checking || (session.supportsMateTeamCreation && !session.mateCommandPending && validText(name, limit: 100))
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Team name", text: $name)
                    .textInputAutocapitalization(.words)
                    .submitLabel(.done)
                    .focused($enteringName)
                    .onSubmit(submit)
                    .disabled(sending || checking)
                    .accessibilityIdentifier("mateTeamName")
                if let error { Text(error).foregroundStyle(.secondary) }
            }
            .defaultFocus($enteringName, true)
            .expandedNavigationTitle("New Team")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(checking ? "Check" : "Create", action: submit)
                        .disabled(!canSubmit)
                        .accessibilityIdentifier("submitMateTeam")
                }
            }
        }
        .onAppear { if let pending = session.pendingMateTeamName { name = pending } }
        .interactiveDismissDisabled(sending)
    }

    private func submit() {
        guard canSubmit else { return }
        let owner = session.ownership
        let recover = checking
        sending = true
        error = nil
        Task {
            defer { sending = false }
            guard owner == session.ownership else { return }
            do {
                let team = if recover { try await session.checkMateTeamCreation() }
                else { try await session.createMateTeam(name: name) }
                guard owner == session.ownership else { return }
                select(team)
                dismiss()
            } catch {
                if owner == session.ownership { self.error = error.localizedDescription }
            }
        }
    }
}

struct MateProfileEditor: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let mate: Mate
    let teams: [MateTeam]
    let original: MateEditableProfile
    @State private var profile: MateEditableProfile
    @State private var team: MateTeamSelection
    @State private var settings: ComposerSettings
    @State private var skills: [MateSkill]
    @State private var permission: String
    @State private var approval: String?
    @State private var rememberedStyles: [String: String] = [:]
    @State private var showingTeamEditor = false
    @State private var showingSkills = false
    @State private var previewActive = false
    private enum Field: Hashable { case name, description, instructions }
    @FocusState private var focusedField: Field?
    @Environment(\.dismiss) private var dismiss

    init(session: BackendSession, mate: Mate, original: MateEditableProfile, teams: [MateTeam]) {
        self.session = session
        self.mate = mate
        self.original = original
        self.teams = teams
        _profile = State(initialValue: original)
        _team = State(initialValue: MateTeamSelection(id: mate.teamId))
        var settings = ComposerSettings(model: mate.model)
        settings.setEffort(mate.details?.effort ?? "", provider: mate.providerId)
        _settings = State(initialValue: settings)
        _skills = State(initialValue: mate.details?.runtime?.skills ?? [])
        _permission = State(initialValue: mate.details?.runtime?.permissionMode ?? "")
        _approval = State(initialValue: mate.details?.runtime?.codexApprovalMode)
    }

    private var provider: String { mate.providerId }
    private var models: [ModelChoice] { session.models[provider] ?? [] }
    private var selectedModel: ModelChoice? { models.first { $0.id == settings.model } }
    private var originalEffort: String { mate.details?.effort ?? "" }
    private var canSelectModel: Bool { session.supportsMateModelEditing && !session.mateCommandPending }
    private var runtime: MateRuntimeSettings? { mate.details?.runtime }
    private var canEditRuntime: Bool { session.supportsMateRuntimeSettings && !session.mateCommandPending && session.isConnected }

    private var change: MateChange? {
        var edited = profile
        edited.name = edited.name.trimmingCharacters(in: .whitespacesAndNewlines)
        edited.description = edited.description.trimmingCharacters(in: .whitespacesAndNewlines)
        edited.instructions = edited.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        let effort = settings.effort(provider: provider)
        let settingsChanged = settings.model != mate.model || effort != originalEffort
        let modelChange = settingsChanged
            ? MateModelChange(model: settings.model, effort: effort, expectedModel: mate.model, expectedEffort: originalEffort)
            : nil
        let skillChange = runtime.flatMap { original -> MateSkillChange? in
            let ids = skills.map(\.id), expectedIds = original.skills.map(\.id)
            return ids == expectedIds ? nil : MateSkillChange(ids: ids, expectedIds: expectedIds)
        }
        let permissionChange = runtime.flatMap { original -> MatePermissionChange? in
            guard permission != original.permissionMode || approval != original.codexApprovalMode else { return nil }
            return MatePermissionChange(mode: permission, expectedMode: original.permissionMode, codex: provider == "codex",
                                        approvalMode: approval, expectedApprovalMode: original.codexApprovalMode)
        }
        guard validText(edited.name, limit: 100), edited.description.utf16.count <= 1000,
              validText(edited.instructions, limit: 16_000),
              !settingsChanged || session.supportsMateModelEditing,
              skillChange == nil && permissionChange == nil || session.supportsMateRuntimeSettings,
              edited != original || team.id != mate.teamId || settingsChanged || skillChange != nil || permissionChange != nil else { return nil }
        return .updateProfile(edited, original: original, teamID: team.id, originalTeamID: mate.teamId,
                              modelChange: modelChange, skillChange: skillChange, permissionChange: permissionChange)
    }

    var body: some View {
        NavigationStack {
            MateEditorForm(session: session, mateID: mate.id, title: "Edit Mate", change: change,
                           avatarBackdrop: profile.avatar, dismissFocus: { focusedField = nil }) {
                TextField("Mate name", text: $profile.name)
                    .font(.largeTitle.weight(.semibold).width(.expanded))
                    .multilineTextAlignment(.center).textInputAutocapitalization(.words)
                    .focused($focusedField, equals: .name).submitLabel(.done)
                    .onSubmit { focusedField = nil }
                    .padding(.horizontal, 24).frame(minHeight: 52)
                    .accessibilityIdentifier("editMateName")
                if let catalogue = MateRobotAssets.catalogue {
                    MateRobotPicker(catalogue: catalogue, avatar: $profile.avatar, remembered: $rememberedStyles,
                                    stageHeight: 185, previewActive: previewActive, isSelecting: true)
                } else {
                    MateRobotThumbnail(preset: nil).frame(height: 140)
                }
                MateTeamPicker(session: session, teams: teams, selection: $team, openEditor: {
                    focusedField = nil
                    showingTeamEditor = true
                }) { name in
                    mateCreationChoiceLabel(name, icon: "icon:users")
                }.frame(maxWidth: 230).padding(.horizontal, 24)
                modelOptions
                VStack(alignment: .leading, spacing: 16) {
                    MateSectionHeading("Description")
                    TextField("Description", text: $profile.description, axis: .vertical)
                        .lineLimit(2...5).focused($focusedField, equals: .description)
                        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                        .modifier(GlassSurface(radius: 20, interactive: false))
                        .accessibilityIdentifier("editMateDescription")
                    MateSectionHeading("Instructions")
                    TextEditor(text: $profile.instructions).frame(minHeight: 120)
                        .scrollContentBackground(.hidden)
                        .focused($focusedField, equals: .instructions)
                        .padding(12).modifier(GlassSurface(radius: 20, interactive: false))
                        .accessibilityLabel("Instructions")
                        .accessibilityIdentifier("editMateInstructions")
                }
                .padding(.horizontal, 20)
                if let runtime {
                    VStack(spacing: 16) {
                        MateSkillsLink(count: skills.count) {
                            focusedField = nil
                            showingSkills = true
                        }
                        .disabled(!canEditRuntime)
                        .accessibilityIdentifier("editMateSkills")
                        if provider == "codex" || provider == "claude_code" {
                            MatePermissionEditor(session: session, provider: provider, runtime: runtime,
                                                 enabled: canEditRuntime, permission: $permission, approval: $approval)
                        }
                    }
                    .padding(.horizontal, 20)
                }
            }
            .trackAppearance($previewActive)
        }
        .task(id: canSelectModel) {
            if canSelectModel { await session.loadModels(provider) }
        }
        .sheet(isPresented: $showingTeamEditor) {
            MateTeamEditor(session: session) { team.select($0) }
        }
        .sheet(isPresented: $showingSkills) {
            MateSkillsEditor(session: session, mate: mate, selected: $skills, editable: true)
        }
        .onChange(of: session.ownership) { _, _ in dismiss() }
    }

    @ViewBuilder private var modelOptions: some View {
        if session.supportsMateModelEditing {
            ModelEffortPicker(providerID: provider, models: models, model: selectedModel, settings: settings,
                              loading: session.loadingModels.contains(provider), enabled: canSelectModel,
                              storedEffortOnly: true, compactWheel: true, error: session.modelErrors[provider],
                              canRetry: canSelectModel, retry: { Task { await session.loadModels(provider, force: true) } },
                              selectModel: { model in
                                  focusedField = nil
                                  settings = mateSettings(settings, selecting: model, provider: provider)
                              }, updateEffort: { settings = $0 })
        } else {
            VStack(spacing: 8) {
                Text(mate.model + " · " + ComposerSettings.effortLabel(originalEffort, provider: provider))
                Text("Update Mains on your computer to change the model and effort.")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 24)
            }
        }
    }
}

func matePermissionTitle(_ mode: String, provider: String) -> String {
    if provider == "codex", mode == "workspace-write" || mode == "profile::workspace" { return "Workspace Write" }
    return PermissionChoice.shortTitle(for: mode, provider: provider) ?? mode
}

func mateApprovalTitle(_ mode: String) -> String {
    switch mode {
    case "on-request": "On request"
    case "untrusted": "Untrusted"
    case "never": "Never"
    case "on-failure": "On failure"
    default: mode
    }
}

private struct MatePermissionEditor: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let provider: String
    let runtime: MateRuntimeSettings
    let enabled: Bool
    @Binding var permission: String
    @Binding var approval: String?
    @State private var catalog: CodexPermissions?
    @State private var failed = false
    @State private var retry = 0
    @State private var fullAccess: String?
    @State private var confirmFullAccess = false

    private var codex: Bool { provider == "codex" }
    private var providerApproval: String { runtime.providerApprovalMode ?? "on-request" }
    private var choices: [PermissionChoice] {
        codex ? catalog?.choices(current: permission) ?? [] : PermissionChoice.choices(provider: provider)
    }

    var body: some View {
        MateInfoSection("Permissions") {
            Menu {
                ForEach(choices) { option in
                    Button {
                        if ["danger-full-access", "profile::danger-full-access"].contains(option.id), option.id != permission {
                            fullAccess = option.id
                            confirmFullAccess = true
                        } else { permission = option.id }
                    } label: {
                        if permission == option.id { Label(matePermissionTitle(option.id, provider: provider), systemImage: "checkmark") }
                        else { Text(matePermissionTitle(option.id, provider: provider)) }
                    }.disabled(option.disabledReason != nil)
                }
            } label: {
                LabeledContent(codex ? "Sandbox or profile" : "Permission mode", value: matePermissionTitle(permission, provider: provider))
            }.disabled(!enabled || choices.isEmpty).accessibilityIdentifier("editMatePermission")
            if codex {
                Menu {
                    Button("Use provider setting") { approval = nil }
                        .disabled(catalog?.allowedApprovalPolicies?.contains(providerApproval) == false)
                    ForEach(["on-request", "untrusted", "never"], id: \.self) { mode in
                        Button {
                            approval = mode
                        } label: {
                            if approval == mode { Label(mateApprovalTitle(mode), systemImage: "checkmark") }
                            else { Text(mateApprovalTitle(mode)) }
                        }.disabled(catalog?.allowedApprovalPolicies?.contains(mode) == false)
                    }
                } label: {
                    LabeledContent("Approval policy", value: approval.map(mateApprovalTitle) ?? "Provider · \(mateApprovalTitle(providerApproval))")
                }.disabled(!enabled || catalog == nil).accessibilityIdentifier("editMateApprovalPolicy")
                if failed { Button("Retry Loading Permissions") { retry += 1 }.disabled(!enabled) }
            }
        }
        .task(id: "\(session.ownership):\(session.isConnected):\(retry)") {
            guard codex, session.isConnected else { catalog = nil; return }
            let owner = session.ownership
            failed = false
            do {
                let result = try await session.codexPermissions(workspaceID: nil)
                if !Task.isCancelled, owner == session.ownership { catalog = result }
            } catch {
                if !Task.isCancelled, owner == session.ownership { catalog = nil; failed = true }
            }
        }
        .alert("Allow Full Access?", isPresented: $confirmFullAccess, presenting: fullAccess) { mode in
            Button("Allow Full Access", role: .destructive) {
                if enabled, choices.contains(where: { $0.id == mode && $0.disabledReason == nil }) { permission = mode }
            }
            Button("Cancel", role: .cancel) { }
        } message: { _ in
            Text("This Mate can run commands outside the workspace sandbox on your computer.")
        }
    }
}

struct MateMemoryEditor: View {
    let session: BackendSession
    let mate: Mate
    @Environment(\.dismiss) private var dismiss
    @State private var note: MateMemoryNote
    @State private var originalTeamID: String?
    @State private var editing: Bool

    init(session: BackendSession, mate: Mate, note: MateMemoryNote) {
        self.session = session
        self.mate = mate
        var note = note
        if note.revision == 0 { note.shared = mate.teamId != nil }
        _note = State(initialValue: note)
        _originalTeamID = State(initialValue: mate.teamId)
        _editing = State(initialValue: note.revision == 0)
    }

    private var change: MateChange? {
        guard validText(note.title, limit: 200), validText(note.content, limit: 6000) else { return nil }
        return .saveMemory(note, expectedTeamID: originalTeamID)
    }

    var body: some View {
        if mate.ready && editing {
            MateEditorForm(session: session, mateID: mate.id, title: note.revision == 0 ? "New Memory" : "Edit Memory",
                           change: change, delete: note.revision > 0 ? .deleteMemory(id: note.id, revision: note.revision) : nil) {
                Section {
                    TextField("Title", text: $note.title)
                    Toggle("Pinned", isOn: $note.pinned)
                        .tint(AppBrand.accent)
                    if note.revision == 0, originalTeamID != nil {
                        Toggle("Share with team", isOn: $note.shared)
                            .tint(AppBrand.accent)
                    } else {
                        LabeledContent("Visibility", value: note.shared ? "Team" : "Private")
                    }
                }
                Section {
                    TextEditor(text: $note.content).frame(minHeight: 150)
                        .accessibilityLabel("Memory text").accessibilityIdentifier("mateMemoryText")
                } header: {
                    MateSectionHeading("Memory")
                }
            }
        } else {
            List {
                Section {
                    Text(note.title).font(.headline.width(.expanded)).accessibilityAddTraits(.isHeader)
                    MateInfoMarkdown(text: note.content)
                }
                Section {
                    LabeledContent("Visibility", value: note.shared ? "Team" : "Private")
                    if note.pinned { Label("Pinned", systemImage: "pin.fill") }
                }
            }
            .listStyle(.insetGrouped)
            .expandedNavigationTitle("Memory")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                if mate.ready {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Edit") { editing = true }
                            .disabled(!session.isConnected || session.mateCommandPending)
                    }
                }
            }
        }
    }
}

struct MateTaskEditor: View {
    let session: BackendSession
    let mateID: String
    var taskID: String? = nil

    @State private var title = ""
    @State private var prompt = ""

    private var change: MateChange? {
        guard validText(prompt, limit: 24_000) else { return nil }
        if let taskID { return .followup(id: taskID, message: prompt) }
        return validText(title, limit: 200) ? .assign(title: title, prompt: prompt) : nil
    }

    var body: some View {
        MateEditorForm(session: session, mateID: mateID, title: taskID == nil ? "New Assignment" : "Follow Up",
                       submit: taskID == nil ? "Assign" : "Send", change: change) {
            if taskID == nil { Section { TextField("Title", text: $title) } }
            Section {
                TextEditor(text: $prompt).frame(minHeight: 160).accessibilityLabel("Task message")
            } header: {
                MateSectionHeading(taskID == nil ? "Task and completion criteria" : "Follow-up message")
            }
        }
    }
}

struct MateTaskDetail: View {
    let session: BackendSession
    let managingMateID: String?
    let task: MateTask
    let openChat: (String) -> Void
    @State private var showFollowup = false
    @State private var confirmCancel = false
    @State private var error: String?

    private var canWrite: Bool { session.isConnected && session.supportsMateAssignments && !session.mateCommandPending }

    var body: some View {
        List {
            Section {
                Text(task.title)
                    .font(.headline)
                    .fontWidth(task.title == "Mate request" ? nil : .expanded)
                    .accessibilityAddTraits(.isHeader)
                LabeledContent("Status", value: mateTaskStatus(task.status))
                if let assignee = task.assignee { LabeledContent("Assigned to", value: assignee.name) }
            }
            if !task.brief.isEmpty {
                Section { MateInfoMarkdown(text: task.brief) } header: { MateSectionHeading("Task brief") }
            }
            if let result = task.result, !result.isEmpty {
                Section { MateInfoMarkdown(text: result) } header: { MateSectionHeading("Report") }
            }
            if !task.evidence.isEmpty {
                Section {
                    ForEach(Array(task.evidence.enumerated()), id: \.offset) { _, evidence in
                        Text(evidence).font(.subheadline)
                    }
                } header: {
                    MateSectionHeading("Evidence")
                }
            }
            if let failure = error ?? task.error {
                Section { Text(failure) } header: { MateSectionHeading("Status details") }
            }
            if session.mateCommandUncertain {
                Section {
                    Button("Check Mate change", systemImage: "arrow.clockwise") { perform(nil) }.disabled(!session.isConnected)
                }
            } else if managingMateID != nil {
                actions
            }
        }
        .listStyle(.insetGrouped)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let id = task.workerRunId {
                Button {
                    openChat(id)
                } label: {
                    Label("Open Chat", systemImage: "bubble.left")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glass)
                .controlSize(.large)
                .disabled(!session.isConnected)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
        }
        .expandedNavigationTitle("Assignment")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { MateRecordDoneButton(checkmark: true) }
        }
        .sheet(isPresented: $showFollowup) {
            if let managingMateID {
                NavigationStack { MateTaskEditor(session: session, mateID: managingMateID, taskID: task.id) }
            }
        }
        .confirmationDialog("Cancel this assignment?", isPresented: $confirmCancel, titleVisibility: .visible) {
            Button("Cancel Assignment", role: .destructive) { perform(.cancelTask(task.id)) }
        }
    }

    @ViewBuilder private var actions: some View {
        if task.hasManagementActions {
            Section {
                if task.status == "blocked" {
                    Button("Follow Up", systemImage: "arrow.turn.up.right") { showFollowup = true }
                }
                if task.status == "uncertain" || (task.status == "completed" && task.error != nil) {
                    Button("Check Delivery", systemImage: "arrow.clockwise") { perform(.checkTask(task.id)) }
                }
                if task.isOpen {
                    Button("Cancel Assignment", role: .destructive) { confirmCancel = true }
                }
            }.disabled(!canWrite)
        }
    }

    private func perform(_ change: MateChange?) {
        let owner = session.ownership
        Task {
            guard owner == session.ownership, session.isConnected else { return }
            do {
                if let change {
                    guard canWrite, let managingMateID else { return }
                    try await session.manageMate(managingMateID, change: change)
                } else {
                    try await session.checkMateCommand()
                }
                error = nil
            } catch {
                if owner == session.ownership { self.error = error.localizedDescription }
            }
        }
    }
}

struct MateRoutineEditor: View {
    let session: BackendSession
    let mate: Mate
    let routine: MateRoutine?
    @State private var schedule: MateRoutineSchedule
    @State private var workspaceID: String?
    @State private var startDate: Date
    @State private var usesStartDate: Bool
    @State private var interval: Int
    @State private var weeklyDays: [Int]

    // The picker edits a calendar date. Only the definition of today uses the routine's timezone.
    private static let dateFormat = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day().dateSeparator(.dash)
    private static let dateCalendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()
    private static let weekdays = [1, 2, 3, 4, 5, 6, 0]

    init(session: BackendSession, mate: Mate, routine: MateRoutine?) {
        self.session = session
        self.mate = mate
        self.routine = routine
        let schedule = routine?.schedule ?? MateRoutineSchedule()
        let rule = routine?.calendar
        _schedule = State(initialValue: schedule)
        _workspaceID = State(initialValue: routine?.workspaceId)
        _startDate = State(initialValue: rule.flatMap { try? Self.dateFormat.parse($0.startDate) } ?? Self.today(in: schedule.timezone))
        _usesStartDate = State(initialValue: routine == nil || rule != nil)
        _interval = State(initialValue: rule?.interval ?? 1)
        let days = rule?.daysOfWeek ?? []
        _weeklyDays = State(initialValue: days.isEmpty ? [schedule.dayOfWeek ?? 1] : days)
    }

    private static func today(in timezone: String) -> Date {
        var localFormat = dateFormat
        localFormat.timeZone = TimeZone(identifier: timezone) ?? .gmt
        return (try? dateFormat.parse(localFormat.format(.now))) ?? .now
    }

    private var canEditCalendar: Bool { session.supportsMateRoutineCalendarEditing }
    private var canEditSchedule: Bool { routine?.canEditSchedule(calendarEditing: canEditCalendar) ?? true }
    private var selectedDays: [Int] { schedule.frequency == .weekly ? weeklyDays : [] }
    private var requiresStartDate: Bool { schedule.frequency == .monthly || interval > 1 || selectedDays.count > 1 }
    private var hasStartDate: Bool { canEditCalendar && (usesStartDate || requiresStartDate) }
    private var savedStartDate: Date? { routine?.calendar.flatMap { try? Self.dateFormat.parse($0.startDate) } }
    private var today: Date { Self.today(in: schedule.timezone) }
    private var validStartDate: Bool {
        let date = Self.dateCalendar.startOfDay(for: startDate)
        return date >= today || date == savedStartDate
    }

    private var frequencies: [MateRoutineSchedule.Frequency] {
        if !canEditCalendar { return [.hourly, .daily, .weekdays, .weekly] }
        return MateRoutineSchedule.Frequency.allCases.filter { $0 != .weekdays || routine?.schedule.frequency == .weekdays }
    }

    private var change: MateChange? {
        guard validText(schedule.title, limit: 200), validText(schedule.prompt, limit: 24_000) else { return nil }
        var value = schedule
        if canEditSchedule && canEditCalendar {
            guard value.frequency != .weekly || !selectedDays.isEmpty, !hasStartDate || validStartDate else { return nil }
            let primaryDay = value.dayOfWeek ?? 1
            value.dayOfWeek = selectedDays.contains(primaryDay) ? primaryDay : selectedDays.first
            if hasStartDate {
                value.calendarChange = .set(.init(startDate: Self.dateFormat.format(startDate), interval: interval, daysOfWeek: selectedDays))
            } else if routine?.calendar != nil {
                value.calendarChange = .clear
            }
        } else if canEditSchedule {
            value.dayOfWeek = value.frequency == .weekly ? value.dayOfWeek ?? 1 : nil
        }
        if let routine { return .updateRoutine(id: routine.id, revision: routine.revision, schedule: value) }
        return .createRoutine(value, workspaceID: workspaceID)
    }

    private var time: Binding<Date> {
        Binding(get: { schedule.wallTime }, set: { value in
            let minutes = Int(value.timeIntervalSince1970) / 60
            schedule.hour = (minutes / 60 % 24 + 24) % 24
            schedule.minute = (minutes % 60 + 60) % 60
        })
    }

    var body: some View {
        MateEditorForm(session: session, mateID: mate.id, title: routine == nil ? "New Routine" : "Routine",
                       submit: routine == nil ? "Create" : "Save", editable: mate.ready, change: change) {
            if mate.ready {
                Section { TextField("Routine name", text: $schedule.title) }
                Section {
                    TextEditor(text: $schedule.prompt).frame(minHeight: 120).accessibilityLabel("Routine task")
                } header: {
                    MateSectionHeading("Task and completion criteria")
                }
                if let routine, !canEditSchedule {
                    Section {
                        LabeledContent("Schedule", value: routine.calendarDescription)
                        LabeledContent("Status", value: routine.statusLabel)
                        LabeledContent("Run in", value: executionLabel)
                    } footer: {
                        Text("Edit the schedule on your computer. You can still change the name and task here.")
                    }
                } else {
                    scheduleFields
                }
            } else {
                Section { MateInfoMarkdown(text: schedule.prompt) } header: { MateSectionHeading(schedule.title) }
                Section {
                    LabeledContent("Repeats", value: routine?.calendarDescription ?? schedule.displayTime)
                    LabeledContent("Run in", value: executionLabel)
                } header: {
                    MateSectionHeading("Schedule")
                }
            }
        }
        .onChange(of: requiresStartDate) { _, required in
            if required { usesStartDate = true }
        }
    }

    private var executionLabel: String {
        guard let workspaceID else { return "Work" }
        return session.workspaces.first(where: { $0.id == workspaceID })?.name ?? "Workspace unavailable"
    }

    private var scheduleFields: some View {
        Section {
            Picker("Repeats", selection: $schedule.frequency) {
                ForEach(frequencies) { frequency in
                    Text(frequency.rawValue.capitalized).tag(frequency)
                }
            }
            if canEditCalendar {
                Picker("Repeat interval", selection: $interval) {
                    let intervals = Array(1...12)
                    let savedInterval = routine?.calendar?.interval ?? 1
                    ForEach(savedInterval > 12 ? intervals + [savedInterval] : intervals, id: \.self) { count in
                        Text(repeatIntervalLabel(count)).tag(count)
                    }
                }
            }
            if schedule.frequency == .weekly {
                if canEditCalendar {
                    weekdayPicker
                } else {
                    Picker("Day", selection: Binding(get: { schedule.dayOfWeek ?? 1 }, set: { schedule.dayOfWeek = $0 })) {
                        ForEach(Array(Calendar.current.weekdaySymbols.enumerated()), id: \.offset) { index, day in Text(day).tag(index) }
                    }
                }
            }
            if canEditCalendar {
                if !requiresStartDate {
                    Toggle("Set start date", isOn: $usesStartDate)
                        .toggleStyle(.switch)
                        .tint(AppBrand.accent)
                }
                if hasStartDate {
                    DatePicker("Start date", selection: $startDate, in: min(today, savedStartDate ?? today)..., displayedComponents: .date)
                        .environment(\.calendar, Self.dateCalendar)
                        .environment(\.timeZone, .gmt)
                }
            }
            if schedule.frequency == .hourly && !hasStartDate {
                Picker("Minute", selection: $schedule.minute) {
                    ForEach(0..<60) { minute in Text(minute, format: .number).tag(minute) }
                }
            } else {
                DatePicker(schedule.frequency == .hourly ? "First run time" : "Time", selection: time, displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, .gmt)
            }
            if routine == nil {
                Picker("Run in", selection: $workspaceID) {
                    Text("Work").tag(nil as String?)
                    ForEach(session.workspaces.filter { !$0.isArchived && $0.isReplica != true }) { workspace in
                        Text(workspace.name).tag(Optional(workspace.id))
                    }
                }
            } else {
                LabeledContent("Run in", value: executionLabel)
            }
        } header: {
            MateSectionHeading("Schedule")
        } footer: {
            if hasStartDate && !validStartDate {
                Text("Choose today or a later start date.")
            } else if canEditCalendar && schedule.frequency == .weekly && selectedDays.isEmpty {
                Text("Choose at least one day.")
            } else if hasStartDate && schedule.frequency == .monthly {
                Text("Uses the last day if a month is shorter than the start date’s day.")
            }
        }
    }

    private var weekdayPicker: some View {
        let calendar = Calendar.current
        let selected = Self.weekdays.filter { weeklyDays.contains($0) }.map { calendar.shortWeekdaySymbols[$0] }
        return Menu {
            ForEach(Self.weekdays, id: \.self) { day in
                Toggle(calendar.weekdaySymbols[day], isOn: Binding(get: { weeklyDays.contains(day) }, set: { enabled in
                    if enabled { weeklyDays.append(day) }
                    else { weeklyDays.removeAll { $0 == day } }
                }))
            }
            .menuActionDismissBehavior(.disabled)
        } label: {
            LabeledContent("Days", value: selected.isEmpty ? "Choose days" : selected.joined(separator: ", "))
        }
    }

    private func repeatIntervalLabel(_ count: Int) -> String {
        let unit = switch schedule.frequency {
        case .hourly: "hour"
        case .daily: "day"
        case .weekdays: "weekday"
        case .weekly: "week"
        case .monthly: "month"
        }
        return "\(count) \(unit)\(count == 1 ? "" : "s")"
    }
}

extension MateRoutine {
    var calendarDescription: String {
        guard let calendar else {
            return scheduleEnabled == nil ? "See full schedule on computer" : schedule.displayTime
        }
        let time = schedule.wallTime.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: .gmt))
        let days = Calendar.current.shortWeekdaySymbols
        let selected = calendar.daysOfWeek.compactMap { days.indices.contains($0) ? days[$0] : nil }.joined(separator: ", ")
        let interval = calendar.interval
        let cadence: String = switch schedule.frequency {
        case .weekly: interval == 1 ? "Weekly" : "Every \(interval) weeks"
        case .monthly: interval == 1 ? "Monthly" : "Every \(interval) months"
        case .daily: interval == 1 ? "Daily" : "Every \(interval) days"
        case .weekdays: interval == 1 ? "Weekdays" : "Every \(interval) weekdays"
        case .hourly: interval == 1 ? "Hourly" : "Every \(interval) hours"
        }
        if schedule.frequency == .hourly { return "\(cadence) · From \(calendar.startDate) at \(time)" }
        return [cadence, selected, time, "From \(calendar.startDate)"].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

extension MateRoutineSchedule {
    fileprivate var wallTime: Date { Date(timeIntervalSince1970: Double(hour * 3600 + minute * 60)) }

    var displayTime: String {
        if frequency == .hourly { return "Hourly at :\(minute.formatted(.number.precision(.integerLength(2))))" }
        let time = wallTime.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: .gmt))
        if frequency == .weekly, let dayOfWeek, Calendar.current.weekdaySymbols.indices.contains(dayOfWeek) {
            return "\(Calendar.current.weekdaySymbols[dayOfWeek]) at \(time)"
        }
        return "\(frequency.rawValue.capitalized) at \(time)"
    }
}

private func validText(_ value: String, limit: Int) -> Bool {
    !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.utf16.count <= limit
}

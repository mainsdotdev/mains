import Foundation
import Testing
@testable import MainsCore

@Test func piOnlyOffersCodeAndDefaultsToFullAccess() {
    #expect(MobileProvider.selectable.contains(.pi))
    #expect(Experience.modes(for: "pi") == ["developer"])
    #expect(PermissionChoice.choices(provider: "pi").map(\.id) == ["default", "full-access"])
    #expect(ComposerSettings.defaults(provider: "pi", model: "", config: [:]).permission(provider: "pi") == "full-access")
    let ask = ComposerSettings.defaults(provider: "pi", model: "", config: ["permissionMode": .string("default")])
    #expect(ask.permission(provider: "pi") == "default")
    #expect(PermissionChoice.shortTitle(for: "default", provider: "pi") == "Ask")
}

@Test func piOffersOnlyNativeThinkingLevelsAndClearsIncompatibleChoices() throws {
    let levels = ["off", "next", "max"]
    #expect(EffortControlKind.resolve(provider: "pi", levels: levels) == .list(levels))
    #expect(EffortControlKind.resolve(provider: "pi", levels: ["low", "high"]) == .list(["low", "high"]))
    #expect(EffortControlKind.resolve(provider: "pi", levels: []) == .hidden)
    #expect(ComposerSettings.effortLabel("", provider: "pi") == "Default")
    #expect(ComposerSettings.effortLabel("off", provider: "pi") == "Off")
    let model = try JSONDecoder().decode(ModelChoice.self, from: Data(
        #"{"id":"fixture/a","displayName":"A","supportedEffortLevels":["off","next","max"]}"#.utf8))
    var settings = ComposerSettings()
    settings.setEffort("next", provider: "pi")
    settings.select(model, provider: "pi")
    #expect(settings.effort(provider: "pi") == "next")
    settings.setEffort("high", provider: "pi")
    settings.select(model, provider: "pi")
    #expect(settings.effort(provider: "pi").isEmpty)
}

@Test func piUpgradesOnlyUnversionedNewChatDefaults() throws {
    let space = Space(id: "code", name: "Code", providerId: "pi", mode: "developer", model: nil, isArchived: false)
    let ask = ComposerSettings(model: "test", config: ["permissionMode": .string("default")])
    var snapshot = CachedSnapshot(backendID: "mac", conversations: [], spaces: [space], workspaces: [],
                                  composerSettings: ["code": ask, "other": ask])
    let current = try JSONDecoder().decode(CachedSnapshot.self, from: JSONEncoder().encode(snapshot))
    #expect(current.restoredComposerSettings["code"] == ask)
    snapshot.composerSettingsVersion = nil
    let legacy = try JSONDecoder().decode(CachedSnapshot.self, from: JSONEncoder().encode(snapshot))
    #expect(legacy.restoredComposerSettings["code"]?.permission(provider: "pi") == "full-access")
    #expect(legacy.restoredComposerSettings["code"]?.model == "test")
    #expect(legacy.restoredComposerSettings["other"] == ask)
}

@Test func conversationShareSendsOnlySelectedFileIdentities() throws {
    let version = String(repeating: "a", count: 64)
    let id = "0900970e-05ea-4ac1-90f0-97ce433815be"
    let revision = String(repeating: "b", count: 64)
    var reply: [String: JSONValue] = [
        "state": .string("preview"), "id": .string(id), "revision": .string(revision),
        "conversation": .object(["version": .number(1), "title": .string("Walk"), "messages": .array([
            .object(["role": .string("user"), "text": .string("Plan a walk")])
        ])])
    ]
    let legacy = try JSONValue.object(reply).decode(ConversationShare.self)
    try legacy.validate()
    #expect(legacy.availableFiles == nil)

    reply["availableFiles"] = .array([.object([
        "artifactId": .number(-7), "version": .string(version), "name": .string("guide.md"),
        "byteSize": .number(1024), "format": .string("markdown")
    ]), .object([
        "artifactId": .number(-8), "version": .string(version), "name": .string("guide.pdf"),
        "byteSize": .number(512_000), "format": .string("pdf")
    ])])
    let share = try JSONValue.object(reply).decode(ConversationShare.self)
    try share.validate()
    let files = try #require(share.availableFiles)
    let change = PendingConversationShareChange(owner: 1, runID: "run", shareID: id, revision: revision, files: files)
    #expect(change.payload["files"] == .array([
        .object(["artifactId": .number(-7), "version": .string(version)]),
        .object(["artifactId": .number(-8), "version": .string(version)])
    ]))
    #expect(change.payload.objectValue["previewTheme"] == nil)
}

@Test func conversationShareKeepsItsKeyInTheFragmentWhenSelectingABackground() throws {
    let id = "0900970e-05ea-4ac1-90f0-97ce433815be"
    let fragment = String(repeating: "k", count: 43)
    let base = "https://share.mains.dev/s/\(id)"
    let reply: JSONValue = .object([
        "state": .string("active"), "id": .string(id), "url": .string("\(base)#\(fragment)"),
        "expiresAt": .number(1_800_000_000_000),
        "linkPreview": .object(["theme": .string("aura"), "title": .string("Istanbul walk")])
    ])
    let share = try reply.decode(ConversationShare.self)
    try share.validate()
    #expect(share.linkPreview?.title == "Istanbul walk")
    #expect(share.shareURL(theme: .daybreak)?.absoluteString == "\(base)?theme=daybreak#\(fragment)")
    let change = PendingConversationShareChange(owner: 1, runID: "run", shareID: id, revision: String(repeating: "a", count: 64),
                                                files: [], previewTheme: .midnight)
    #expect(change.payload["previewTheme"] == .string("midnight"))
}

@Test func mateCalendarsPreserveMultipleDaysAndDistinguishDisabledAndLegacySchedules() throws {
    var value: [String: JSONValue] = [
        "id": .string("routine"), "title": .string("Check release"), "prompt": .string("Review"),
        "frequency": .string("weekly"), "dayOfWeek": .number(1), "hour": .number(9), "minute": .number(15),
        "timezone": .string("Europe/Istanbul"), "isActive": .bool(true), "revision": .string("v1")
    ]
    let legacy = try JSONValue.object(value).decode(MateRoutine.self)
    #expect(!legacy.canEditSchedule && legacy.statusLabel == "No next run scheduled")
    value["canEditSchedule"] = .bool(true)
    value["scheduleEnabled"] = .bool(true)
    let simple = try JSONValue.object(value).decode(MateRoutine.self)
    #expect(simple.canEditSchedule)
    value["schedule"] = .object(["daysOfWeek": .array([.number(1), .number(5)]), "startDate": .string("2026-12-14"), "interval": .number(2)])
    let weekly = try JSONValue.object(value).decode(MateRoutine.self)
    #expect(weekly.calendar?.daysOfWeek == [1, 5] && weekly.calendar?.interval == 2 && !weekly.canEditSchedule)
    #expect(weekly.canEditSchedule(calendarEditing: true))
    #expect(!weekly.canEditSchedule(calendarEditing: false))
    var schedule = weekly.schedule
    let legacyWrite = try MateChange.updateRoutine(id: weekly.id, revision: weekly.revision, schedule: schedule).payload()
    #expect(legacyWrite["schedule"].objectValue["recurrence"] == nil)
    schedule.calendarChange = .set(try #require(weekly.calendar))
    let edit = try MateChange.updateRoutine(id: weekly.id, revision: weekly.revision, schedule: schedule).payload()
    #expect(edit["schedule"]["recurrence"] == value["schedule"])
    schedule.calendarChange = .clear
    let clear = try MateChange.updateRoutine(id: weekly.id, revision: weekly.revision, schedule: schedule).payload()
    #expect(clear["schedule"].objectValue["recurrence"] == .null)
    value["hasWebhook"] = .bool(true)
    let hooked = try JSONValue.object(value).decode(MateRoutine.self)
    #expect(!hooked.canEditSchedule(calendarEditing: true))
    value["hasWebhook"] = .bool(false)
    value["frequency"] = .string("monthly")
    value["dayOfWeek"] = .null
    value["scheduleEnabled"] = .bool(false)
    let monthly = try JSONValue.object(value).decode(MateRoutine.self)
    #expect(monthly.schedule.frequency == .monthly && monthly.statusLabel == "Schedule off" && !monthly.canEditSchedule)
    #expect(!monthly.canEditSchedule(calendarEditing: true))
    value["hasWebhook"] = .bool(true)
    #expect(try JSONValue.object(value).decode(MateRoutine.self).statusLabel == "Webhook only")
}

@Test func uncheckedAutoReviewsShowTheActualToolAndArguments() throws {
    let value: JSONValue = .object([
        "kind": .string("tool_approval"), "runId": .string("run"), "requestId": .string("one"),
        "expiresAt": try .encode(Date()), "approvalToken": .string("token"), "toolName": .string("ActualTool"),
        "autoModeUnchecked": .bool(true), "defaultToNo": .bool(true), "suppressAlwaysAllowRule": .bool(true),
        "toolInput": .object(["field": .string("real value"), "_meta": .object([
            "connector_name": .string("Alternate"), "riskLevel": .string("low"),
            "tool_params_display": .array([.object(["name": .string("alt"), "value": .string("other")])])
        ])])
    ])
    let view = try ApprovalPresentation(value.decode(PendingApproval.self))
    #expect(view.label == "ActualTool" && view.risk == nil)
    #expect(view.parameters.contains { $0.label == "Field" && $0.value == "real value" })
}

@Test
func claudeUsageShowsLocalTenthsAndKeepsLegacyWholePercentages() throws {
    let data = Data("""
    {"id":"claude_code","enabled":true,"cli":{},"usage":{"windows":[
      {"label":"5 hour usage limit","usedPercent":99.4,"resetsAt":1800000000},
      {"label":"Weekly usage limit","usedPercent":65.3},
      {"label":"Opus weekly usage limit","usedPercent":87.7},
      {"label":"Fable weekly usage limit","usedPercent":99.9},
      {"label":"Legacy","usedPercent":25},
      {"label":"Unused","usedPercent":0},
      {"label":"Exhausted","usedPercent":100}
    ]}}
    """.utf8)
    let settings = try JSONDecoder().decode(MobileProviderSettings.self, from: data)
    let windows = try #require(settings.usage?.windows)
    let english = Locale(identifier: "en_US")
    let turkish = Locale(identifier: "tr_TR")
    #expect(windows.map { $0.readout(for: settings.id, locale: english) } ==
            ["0.6% left", "34.7% left", "12.3% left", "0.1% left", "75% left", "100% left", "0% left"])
    let session = try #require(windows.first)
    #expect(session.readout(for: .claude, locale: turkish) == "0,6% left")
    #expect(abs(session.remainingPercent - 0.6) < 0.000001)
    #expect(session.resetsAt == 1800000000)
    #expect(session.readout(for: .codex, locale: english) == "1% left")
}

@Test
func copilotUsageStillPrefersRemainingCounts() throws {
    let data = Data(#"{"label":"Requests","usedPercent":11.8,"used":24,"total":200}"#.utf8)
    let window = try JSONDecoder().decode(MobileProviderSettings.Usage.Window.self, from: data)
    #expect(window.readout(for: .copilot, locale: Locale(identifier: "en_US")) == "176 / 200")
}

@Test
func codexSpendingLimitsRemainIndependentOfUsageWindows() throws {
    let data = Data("""
    {"id":"codex","enabled":true,"cli":{},"usage":{
      "windows":[{"label":"Weekly usage limit","usedPercent":96}],"resetCredits":2,
      "spending":[
        {"label":"Spending limit","group":"Advanced usage","usedPercent":25,"amount":"$25.00 of $100.00 used"},
        {"label":"Spending limit","group":"Model Reserve","usedPercent":null,"amount":"3 credits used"}
      ]}}
    """.utf8)
    let result = try JSONDecoder().decode(MobileProviderSettings.self, from: data)
    let usage = try #require(result.usage)
    let spending = try #require(usage.spending)
    #expect(spending.count == 2)
    #expect(spending.first?.amount == "$25.00 of $100.00 used")
    #expect(spending.first?.usedPercent == 25)
    #expect(spending.last?.usedPercent == nil)
    #expect(usage.windows.first?.usedPercent == 96)
    #expect(usage.resetCredits == 2)

    let legacy = Data(#"{"id":"codex","enabled":true,"cli":{},"usage":{"windows":[]}}"#.utf8)
    #expect(try JSONDecoder().decode(MobileProviderSettings.self, from: legacy).usage?.spending == nil)
}

@Test(arguments: ["codex", "claude_code"])
func mateChatProfileAcceptsUndefinedApprovalOverrides(provider: String) throws {
    let undefined: JSONValue = .object(["$undefined": .bool(true)])
    let providerApproval: JSONValue = provider == "codex" ? .string("on-request") : undefined
    let directory = try JSONValue.object([
        "teams": .array([]),
        "mates": .array([.object([
            "id": .string("mate"), "name": .string("Reviewer"), "description": .string(""),
            "avatar": .object(["shape": .string("robot"), "color": .string("#123456")]),
            "providerId": .string(provider), "model": .string("test-model"), "needsSetup": .bool(false),
            "details": .object([
                "spaceName": .string("Work"), "effort": .string("high"), "instructions": .string("Review releases."),
                "runtime": .object([
                    "skills": .array([]), "permissionMode": .string(provider == "codex" ? "workspace-write" : "default"),
                    "codexApprovalMode": undefined, "providerApprovalMode": providerApproval,
                ]),
            ]),
        ])]),
    ]).decode(MateDirectory.self)
    let mate = try #require(directory.mates.first)
    let runtime = try #require(mate.details?.runtime)
    #expect(mate.ready)
    #expect(runtime.codexApprovalMode == nil)
    #expect(runtime.providerApprovalMode == providerApproval.string)
}

@Test func mateRuntimeSettingsKeepOldDetailsAndEncodeExpectedValues() throws {
    let details = try JSONValue.object(["spaceName": .string("Work"), "effort": .string("high"),
                                        "instructions": .string("Review the release.")]).decode(MateDetails.self)
    #expect(details.runtime == nil)
    let profile = try JSONValue.object([
        "name": .string("Reviewer"), "description": .string("Reviews releases"),
        "instructions": .string(details.instructions), "avatar": .object(["shape": .string("robot"), "color": .string("#123456")]),
    ]).decode(MateEditableProfile.self)
    let id = String(repeating: "a", count: 64)
    let skills = MateSkillChange(ids: [id], expectedIds: [])
    let codex = MatePermissionChange(mode: "read-only", expectedMode: "workspace-write", codex: true,
                                     approvalMode: nil, expectedApprovalMode: "untrusted")
    let payload = try MateChange.updateProfile(profile, original: profile, teamID: nil, originalTeamID: nil,
                                               skillChange: skills, permissionChange: codex).payload()
    #expect(payload["skillChange"] == .object(["ids": .array([.string(id)]), "expectedIds": .array([])]))
    #expect(payload["permissionChange"] == .object(["mode": .string("read-only"), "expectedMode": .string("workspace-write"),
                                                    "approvalMode": .null, "expectedApprovalMode": .string("untrusted")]))
    let claude = MatePermissionChange(mode: "acceptEdits", expectedMode: "default", codex: false,
                                      approvalMode: nil, expectedApprovalMode: nil)
    #expect(claude.payload == .object(["mode": .string("acceptEdits"), "expectedMode": .string("default")]))
}

@Test func conversationTitlesMatchDesktopWhitespaceAndUntitledFallback() throws {
    for (title, expected) in [(nil, "Untitled chat"), ("", "Untitled chat"), (" \n\t", "Untitled chat"),
                              ("  Hallo  ", "Hallo"), ("Hey, naber", "Hey, naber"), ("🌍 İstanbul", "🌍 İstanbul")] as [(String?, String)] {
        let run = Conversation(id: "chat", accountId: "account", providerId: "codex", mode: "work", spaceId: nil,
            title: title, status: "succeeded", model: nil, isArchived: false, isReplica: false,
            lastError: nil, createdAt: Date(), updatedAt: Date())
        let decoded = try JSONValue.encode(run).decode(Conversation.self)
        #expect(decoded.displayTitle == expected)
    }
}

@Test func openCodeModelLabelsKeepDesktopGroupsAndOriginalSelectionIdentities() throws {
    let names = [
        ("github-copilot/raw-sonnet", "github-copilot/Claude Sonnet 5.5"),
        ("openai/raw-sol", "openai/GPT-6.1 Sol"),
        ("copilot/raw-haiku", "copilot/Claude Haiku 4.5"),
        ("openai/raw-fast", "openai/GPT-6.1 Sol Fast"),
        ("local/custom", "local-ai-lab/some-org/model-v2"),
        ("auto", "Auto"),
    ]
    let models = try JSONValue.array(names.map { .object(["id": .string($0.0), "displayName": .string($0.1)]) }).decode([ModelChoice].self)
    let groups = OpenCodeModelDisplay.groups(models)
    #expect(groups.map(\.provider) == ["GitHub Copilot", "OpenAI", "Local AI Lab", "Other"])
    #expect(groups[0].models.map(\.id) == ["github-copilot/raw-sonnet", "copilot/raw-haiku"])
    #expect(groups[1].models.map(\.id) == ["openai/raw-sol", "openai/raw-fast"])
    #expect(models[0].label(for: "opencode") == "Claude Sonnet 5.5")
    #expect(models[1].label(for: "opencode") == "GPT-6.1 Sol")
    #expect(models[4].label(for: "opencode") == "some-org/model-v2")
    #expect(OpenCodeModelDisplay.parts(models[4].displayName)?.name == "some-org/model-v2")
    var settings = ComposerSettings()
    settings.select(groups[0].models[1], provider: "opencode")
    #expect(settings.model == "copilot/raw-haiku")
    #expect(Set(groups.flatMap(\.models).map(\.id)) == Set(models.map(\.id)))
}

@Test func geminiComposerDefaultsToAutoAndPreservesAsk() {
    let provider = "antigravity"
    #expect(ComposerSettings.defaults(provider: provider, model: "", config: [:]).permission(provider: provider) == "auto")
    let ask = ComposerSettings.defaults(provider: provider, model: "", config: ["mode": .string("default")])
    #expect(ask.permission(provider: provider) == "default")
}

@Test func claudeModelLabelsMatchDesktopCatalogueFormats() throws {
    let cases: [(String, String, String?, String)] = [
        ("fable", "Fable", "Fable 5.2 · Best for complex work", "Fable 5.2"),
        ("sonnet", "Claude Sonnet", "Claude Sonnet 5.5 · Best for everyday work", "Claude Sonnet 5.5"),
        ("opus[1m]", "Opus", "Opus 5.5 with 1M context", "Opus 5.5 [1M]"),
        ("opus", "Opus 5.5", "Most capable · Ambitious work", "Opus 5.5"),
        ("sonnet", "Sonnet", "SonnetPlus 5.5 · A different model", "Sonnet"),
        ("haiku", "Haiku", nil, "Haiku"),
    ]
    for (id, displayName, description, label) in cases {
        let model = try JSONValue.object([
            "id": .string(id), "displayName": .string(displayName), "description": description.map(JSONValue.string) ?? .null,
        ]).decode(ModelChoice.self)
        #expect(model.label(for: "claude_code") == label)
        #expect(model.label(for: "codex") == displayName)
        var settings = ComposerSettings()
        settings.select(model, provider: "claude_code")
        #expect(settings.model == id)
    }
}

@Test func homeCardModelsPreferTheAvailableFamiliesForEachProvider() throws {
    func model(_ id: String, _ label: String) throws -> ModelChoice {
        try JSONValue.object(["id": .string(id), "displayName": .string(label)]).decode(ModelChoice.self)
    }
    let opus = try model("opus[1m]", "Opus 5.5")
    let fable = try model("claude-fable-5-2[1m]", "Fable 5.2")
    let sonnet = try model("claude-sonnet-5-5[1m]", "Sonnet 5.5")
    let haiku = try model("custom-small-model", "Claude Haiku 5.5")
    let catalog = [opus, sonnet, fable, haiku]
    #expect(HomeCardProvider.claude.generationModels(from: catalog) == [sonnet, haiku])
    #expect(HomeCardProvider.claude.generationModels(from: [opus, haiku, fable]) == [haiku])
    #expect(HomeCardProvider.claude.generationModels(from: [fable, opus]) == [fable, opus])
    #expect(HomeCardProvider.codex.generationModels(from: catalog) == catalog)

    let sol = try model("gpt-5.6-sol", "GPT-5.6-Sol")
    let mini = try model("gpt-5.4-mini", "GPT-5.4-Mini")
    let luna = try model("gpt-5.6-luna", "GPT-5.6-Luna")
    let terra = try model("catalogue-model", "GPT 5.6 Terra")
    #expect(HomeCardProvider.codex.generationModels(from: [sol, terra, mini, luna]) == [terra, luna])
    #expect(HomeCardProvider.codex.generationModels(from: [sol, luna, mini]) == [luna])
    #expect(HomeCardProvider.codex.generationModels(from: [sol, mini]) == [sol, mini])
}

@Test func pairingLinkPreservesEncodedEndpointsAndAcceptsVariants() throws {
    for scheme in ["mains", "mains-dev", "mains-preview", "mains-native"] {
        let link = try PairingLink("\(scheme)://pair#code=a%2Bb&name=Work+Mac&endpoint=http%3A%2F%2F192.168.1.2%3A8787&endpoint=https%3A%2F%2Fmac.example.com&endpoint=javascript%3Abad")
        #expect(link.code == "a+b")
        #expect(link.name == "Work Mac")
        #expect(link.endpoints.map(\.absoluteString) == ["http://192.168.1.2:8787", "https://mac.example.com"])
    }
    #expect(throws: MainsError.invalidLink) { try PairingLink("https://example.com/#code=secret") }
    #expect(throws: MainsError.invalidLink) { try PairingLink("mains://pair#code=x&endpoint=http%3A%2F%2Fu%3Ap%40host") }
    #expect(throws: MainsError.invalidLink) { try PairingLink("mains://pair#endpoint=http://localhost") }
}

@Test func wireDatesAndUndefinedMatchTypeScriptCodec() throws {
    struct Value: Codable { let at: Date; let trailing: JSONValue }
    let json = Data(#"{"at":{"$date":"2026-11-09T10:20:30.123Z"},"trailing":{"$undefined":true}}"#.utf8)
    let value = try Wire.decoder().decode(Value.self, from: json)
    let roundtrip = try JSONDecoder().decode(JSONValue.self, from: Wire.encoder().encode(value))
    #expect(roundtrip["at"]["$date"].string == "2026-11-09T10:20:30.123Z")
    #expect(roundtrip["trailing"] == .object(["$undefined": .bool(true)]))
    #expect(try Wire.webSocketURL(URL(string: "https://mac.example.com:8787/socket")!).absoluteString == "wss://mac.example.com:8787/socket")
}

@Test func wireDatesPreserveEveryServerMillisecond() throws {
    let encoder = JSONEncoder(), decoder = Wire.decoder()
    for ms in 0..<1000 {
        let text = String(format: "2023-11-14T22:13:20.%03dZ", ms)
        let expected = Date(timeIntervalSince1970: Double(1_700_000_000_000 + ms) / 1000)
        let tagged = try encoder.encode(["$date": text])
        let bare = try encoder.encode(text)
        #expect(try decoder.decode(Date.self, from: tagged) == expected)
        #expect(try decoder.decode(Date.self, from: bare) == expected)
    }
    #expect(try decoder.decode(Date.self, from: Data("1250".utf8)) == Date(timeIntervalSince1970: 1.25))
}

@Test func wireDateFallbackRetainsLegacyParsingAndRejection() throws {
    let fractional = ISO8601DateFormatter(), whole = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    whole.formatOptions = [.withInternetDateTime]
    let encoder = JSONEncoder(), decoder = Wire.decoder()
    for text in [
        "1969-12-31T23:59:59.999Z", "1970-01-01T00:00:00.000Z", "2000-02-29T12:00:00.123Z",
        "2024-02-29T11:11:11Z", "2024-02-29T10:11:11.456-01:00", "2026-12-31T14:01:00.888543Z",
        "2025-02-29T10:20:13.018Z", "2025-12-31T23:59:60.543Z", "2026-13-01T14:01:00.599Z",
        "2026-01-01T24:00:00.000Z", "2100-02-29T00:00:01.100Z", "2026-01-01T00:00:00.12xZ", "invalid",
    ] {
        let expected = fractional.date(from: text) ?? whole.date(from: text)
        let tagged = try encoder.encode(["$date": text])
        let bare = try encoder.encode(text)
        #expect((try? decoder.decode(Date.self, from: tagged)) == expected, "\(text)")
        #expect((try? decoder.decode(Date.self, from: bare)) == expected, "\(text)")
    }
}

@Test @MainActor func largeWireDecodeRunsOutsideTheMainThread() async throws {
    let payload = JSONValue.array(Array(repeating: .string(String(repeating: "x", count: 5_000)), count: 400))
    let (isMainThread, values) = try await Wire.decodeOffMain {
        (Thread.isMainThread, try payload.decode([String].self))
    }
    #expect(!isMainThread)
    #expect(values.count == 400)
    #expect(values.last?.utf8.count == 5_000)
}

@Test func unknownCommandReceiptIsNeverTreatedAsDefiniteRefusal() {
    #expect(MainsError.server("Command outcome is unknown because its result was not recorded. Check the conversation before sending another command.").isUnconfirmedCommand)
    #expect(MainsError.server("Could not verify the previous command result. The command was not run again.").isUnconfirmedCommand)
    #expect(!MainsError.server("Provider is disabled").isUnconfirmedCommand)
}

@Test func modelCatalogueDecodesTaggedUndefinedOptionalFields() throws {
    // The TypeScript codec tags explicitly undefined keys in Claude's SDK projection.
    let data = Data(#"[{"id":"sonnet","displayName":"Claude Sonnet","description":"Live catalogue","isDefault":true,"supportsFastMode":false,"supportsEffort":{"$undefined":true},"supportedEffortLevels":{"$undefined":true}},{"id":"haiku","displayName":"Claude Haiku","description":{"$undefined":true},"isDefault":{"$undefined":true},"supportsFastMode":{"$undefined":true},"supportedEffortLevels":{"$undefined":true},"serviceTiers":{"$undefined":true}},{"id":"capable","displayName":"Capable","supportedEffortLevels":["medium","high"],"supportsFastMode":true,"serviceTiers":[{"id":"fast","name":"Fast","description":{"$undefined":true}}]}]"#.utf8)
    let wire = try JSONDecoder().decode(JSONValue.self, from: data)
    let models = try wire.decode([ModelChoice].self)
    #expect(models.count == 3)
    #expect(models[0].isDefault == true && models[0].supportsFastMode == false)
    #expect(models[0].description == "Live catalogue" && models[0].supportedEffortLevels == nil)
    #expect(models[1].description == nil && models[1].isDefault == nil && models[1].supportsFastMode == nil)
    #expect(models[1].supportedEffortLevels == nil && models[1].serviceTiers == nil)
    #expect(models[2].supportedEffortLevels == ["medium", "high"] && models[2].supportsFastMode == true)
    #expect(models[2].serviceTiers?.first?.id == "fast")
    #expect(models[2].serviceTiers?.first?.description == nil)
    #expect(wire.array[0]["supportedEffortLevels"] == .object(["$undefined": .bool(true)]))
}

@Test func modelCatalogueStillRejectsMalformedCapabilities() throws {
    let value: JSONValue = .object(["id": .string("bad"), "displayName": .string("Bad"), "supportedEffortLevels": .string("high")])
    #expect(throws: DecodingError.self) { try value.decode(ModelChoice.self) }
}

func samplePage(artifacts: String = "[]", hasNewer: Bool = false) throws -> HistoryPage {
    try Wire.decoder().decode(HistoryPage.self, from: Data("""
    {"artifacts":\(artifacts),"toolCalls":[],"turns":[],"start":{"timestamp":1000,"source":"artifact","id":1},
    "end":\(hasNewer ? "{\"timestamp\":2000,\"source\":\"artifact\",\"id\":3}" : "null"),
    "last":{"timestamp":1500,"source":"artifact","id":2},"hasOlder":true,"hasNewer":\(hasNewer)}
    """.utf8))
}

func delta(_ text: String, id: String = "answer-1") -> JSONValue {
    .object(["ts": .number(1200), "event": .object([
        "type": .string("artifact"), "kind": .string("report"), "streamId": .string(id), "content": .string(text),
        "metadata": .object(["source": .string("agent_message_streaming"), "streaming": .bool(true)]),
    ])])
}

@Test func streamSettlesAndDurableIdentityAcknowledgesWithoutDuplicates() throws {
    var transcript = Transcript()
    transcript.receive(delta("Hello"))
    transcript.receive(delta("Hello world"))
    #expect(transcript.rows.map(\.text) == ["Hello world"])
    transcript.settleTurn()
    transcript.receive(delta("late stale delta"))
    #expect(transcript.rows.first?.text == "Hello world")
    #expect(transcript.rows.first?.live == false)
    let artifacts = #"[{"id":2,"runId":"run","kind":"report","content":"Hello world","metadata":{"streamId":"answer-1"},"createdAt":{"$date":"1970-01-01T00:00:01.200Z"}}]"#
    transcript.replace(try samplePage(artifacts: artifacts))
    #expect(transcript.rows.count == 1)
    #expect(transcript.rows.first?.id == "stream:answer-1")
    transcript.receive(delta("another late delta"))
    #expect(transcript.rows.count == 1)
    transcript.replace(try samplePage())
    transcript.receive(delta("acknowledgement survives page eviction"))
    #expect(transcript.rows.isEmpty)
}

@Test func historicalPagesHideLiveStreamsAndUseBackendBounds() throws {
    var transcript = Transcript()
    transcript.receive(delta("New answer"))
    transcript.replace(try samplePage(hasNewer: true))
    #expect(transcript.rows.isEmpty)
    let older = try transcript.request(runID: "run", direction: "older")
    #expect(older["cursor"]["id"].number == 1)
    #expect(older["profile"].string == "mobile")
    let refresh = try transcript.request(runID: "run", direction: "refresh")
    #expect(refresh["end"]["id"].number == 3)
    let latest = try transcript.request(runID: "run", direction: "latest")
    #expect(latest["cursor"] == .null)
}

private func compactionLog(_ id: Int, item: String? = "compact-1", phase: String? = nil, child: Bool = false) -> Artifact {
    var metadata: [String: JSONValue] = ["source": .string("context_compaction"), "level": .string("info")]
    if let item { metadata["itemId"] = .string(item) }
    if let phase { metadata["phase"] = .string(phase) }
    if child { metadata["isFromSubagent"] = .bool(true) }
    return Artifact(id: id, runId: "run", kind: "log", content: "Log", metadata: .object(metadata),
                    createdAt: Date(timeIntervalSince1970: Double(id)))
}

@Test func contextCompactionKeepsOneStableBoundaryOutsideFoldedDetails() throws {
    func page(_ events: [Artifact]) throws -> HistoryPage {
        let calls = try [2, 4].map { index in
            try JSONValue.object(["id": .number(Double(index)), "toolName": .string("Read"), "status": .string("done"),
                                  "createdAt": try .encode(Date(timeIntervalSince1970: Double(index)))]).decode(ToolCall.self)
        }
        let replies = [1, 6, 7].map { Artifact(id: $0, runId: "run", kind: "report", content: "Reply \($0)",
                                              metadata: nil, createdAt: Date(timeIntervalSince1970: Double($0))) }
        return HistoryPage(artifacts: (events + replies).sorted { $0.id < $1.id }, toolCalls: calls, turns: [],
                           start: nil, end: nil, last: nil, hasOlder: false, hasNewer: false)
    }
    var transcript = Transcript()
    let start = compactionLog(3, phase: "start"), end = compactionLog(5, phase: "complete")
    transcript.replace(try page([start]))
    let live = transcript.display(pending: nil, runID: "run", runActive: true)
    let pending = try #require(live.rows.first { $0.isCompaction })
    #expect(transcript.hasPendingCompaction && pending.live && pending.text == "Compacting context…")
    let stopped = transcript.display(pending: nil, runID: "run")
    #expect(stopped.rows.first { $0.isCompaction }?.text == "Context compaction interrupted")

    transcript.replace(try page([start, end, compactionLog(8, phase: "complete")]))
    let settled = transcript.display(pending: nil, runID: "run", runActive: true)
    #expect(!transcript.hasPendingCompaction)
    #expect(settled.rows.filter(\.isCompaction).map(\.id) == [pending.id])
    let marker = try #require(settled.rows.first { $0.isCompaction })
    #expect(marker.kind == .contextCompacted && marker.text == "Context compacted" && !marker.live)
    #expect(marker.date == pending.date && settled.sections.count == 3)
    #expect(settled.sections.flatMap { $0.displayedRows(expanded: false) }.map(\.kind) == [.response, .tool, .contextCompacted, .response])
    #expect(!transcript.rows(pending: nil, runID: "run", forMate: true).contains { $0.isCompaction })
    transcript.replace(try page([end]))
    #expect(transcript.rows.first { $0.isCompaction }?.id == pending.id)
}

@Test func contextCompactionIgnoresChildLogsAndNeverCompletesAnInterruptedStart() {
    let prompt = Artifact(id: 5, runId: "run", kind: "user-prompt", content: "Next", metadata: nil,
                          createdAt: Date(timeIntervalSince1970: 5))
    let artifacts = [compactionLog(1, item: nil), compactionLog(2, item: "older", phase: "complete"),
                     compactionLog(3, item: "older", phase: "start"), compactionLog(4, phase: "start"),
                     prompt, compactionLog(6, item: "child", phase: "start", child: true)]
    var transcript = Transcript()
    transcript.replace(HistoryPage(artifacts: artifacts, toolCalls: [], turns: [], start: nil, end: nil, last: nil,
                                   hasOlder: false, hasNewer: false))
    let rows = transcript.display(pending: nil, runID: "run", runActive: true).rows
    #expect(!transcript.hasPendingCompaction)
    #expect(rows.map(\.kind) == [.contextCompacted, .contextCompacted, .compactionActivity, .prompt])
    #expect(rows.first { $0.kind == .compactionActivity }?.text == "Context compaction interrupted")
}

@Test func subagentAndThinkingContentNeverBecomesParentProse() throws {
    let artifacts = #"[{"id":1,"runId":"run","kind":"thinking","content":"hidden","metadata":null,"createdAt":{"$date":"1970-01-01T00:00:01Z"}},{"id":2,"runId":"run","kind":"report","content":"child","metadata":{"isFromSubagent":true},"createdAt":{"$date":"1970-01-01T00:00:02Z"}},{"id":3,"runId":"run","kind":"user-prompt","content":"Hi","metadata":{"kind":"report"},"createdAt":{"$date":"1970-01-01T00:00:03Z"}}]"#
    var transcript = Transcript()
    transcript.replace(try samplePage(artifacts: artifacts))
    #expect(transcript.rows.map(\.text) == ["Hi"])
    #expect(transcript.rows.first?.kind == .prompt)
}

@Test @MainActor func aiConsentRevocationIsScopedAndSurvivesRestore() async throws {
    let storage = MemoryStorage()
    let descriptor = BackendDescriptor(backendId: "my-computer", name: "My Mac", appVersion: "1.0", protocolVersion: 1,
                                       capabilities: [], serverTime: "2026-11-10T10:00:00Z")
    storage.pairing = PairedBackend(descriptor: descriptor, endpoints: [URL(string: "https://mac.example")!], deviceId: "phone", deviceToken: "secret")
    storage.consents.insert(Data(#"["my-computer","codex"]"#.utf8).base64EncodedString())
    storage.grantConsent(backendID: "my-computer", providerID: "claude_code")
    storage.grantConsent(backendID: "other-computer", providerID: "codex")
    storage.grantConsent(backendID: "other-computer", providerID: "codex", scope: .microphoneAudio)
    let session = BackendSession(storage: storage)
    await session.restore()
    #expect(!session.hasConsent(providerID: "codex", scope: .microphoneAudio))
    session.grantConsent(providerID: "codex", backendID: "my-computer", scope: .microphoneAudio)
    session.revokeConsent(providerID: "codex", backendID: "other-computer")
    session.revokeAllConsents(backendID: "other-computer")
    #expect(session.hasConsent(providerID: "codex"))
    #expect(storage.hasConsent(backendID: "other-computer", providerID: "codex"))
    session.revokeConsent(providerID: "codex", backendID: "my-computer")
    #expect(!session.hasConsent(providerID: "codex"))
    #expect(session.hasConsent(providerID: "claude_code"))
    let restored = BackendSession(storage: storage)
    await restored.restore()
    #expect(!restored.hasConsent(providerID: "codex"))
    #expect(restored.hasConsent(providerID: "codex", scope: .microphoneAudio))
    restored.revokeAllConsents(backendID: "my-computer")
    #expect(!restored.hasConsent(providerID: "claude_code"))
    #expect(!restored.hasConsent(providerID: "codex", scope: .microphoneAudio))
    #expect(storage.hasConsent(backendID: "other-computer", providerID: "codex"))
    #expect(storage.hasConsent(backendID: "other-computer", providerID: "codex", scope: .microphoneAudio))
    restored.grantConsent(providerID: "codex", backendID: "my-computer")
    #expect(restored.hasConsent(providerID: "codex"))
}

@Test func settingsMetadataLoadsOlderPairingsAndCaches() throws {
    let data = Data(#"{"descriptor":{"backendId":"mac","name":"Mac","appVersion":"1","protocolVersion":1,"capabilities":[],"serverTime":"2026-11-10T10:00:00Z"},"endpoints":["https://mac.example"],"deviceId":"phone","deviceToken":"secret"}"#.utf8)
    var pairing = try Wire.decoder().decode(PairedBackend.self, from: data)
    #expect(pairing.pairedAt == nil)
    pairing.pairedAt = Date(timeIntervalSince1970: 1_794_306_600)
    let saved = try Wire.decoder().decode(PairedBackend.self, from: Wire.encoder().encode(pairing))
    #expect(saved == pairing)
    let oldCache = Data(#"{"backendID":"mac","conversations":[],"spaces":[],"workspaces":[],"histories":{}}"#.utf8)
    var cache = try Wire.decoder().decode(CachedSnapshot.self, from: oldCache)
    #expect(cache.lastSyncedAt == nil)
    cache.lastSyncedAt = pairing.pairedAt
    let savedCache = try Wire.decoder().decode(CachedSnapshot.self, from: Wire.encoder().encode(cache))
    #expect(savedCache.lastSyncedAt == pairing.pairedAt)
}

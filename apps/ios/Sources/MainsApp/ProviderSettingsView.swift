import SwiftUI

struct ProviderSettingsView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let provider: MobileProvider
    #if MAINS_GPT_LIVE
    @AppStorage(VoiceOrbStyle.storageKey) private var voiceOrbStyle = VoiceOrbStyle.water
    #endif
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: MobileProviderSettings?
    @State private var loadError: String?
    @State private var styleError: String?
    @State private var request: UUID?

    private struct ReadKey: Equatable {
        let owner: Int
        let connected: Bool
        let supported: Bool
    }

    private var readKey: ReadKey {
        ReadKey(owner: session.ownership, connected: session.isConnected, supported: session.supportsMobileProviderSettings)
    }
    private var title: LocalizedStringKey { LocalizedStringKey(Provider.name(provider.id)) }

    var body: some View {
        SettingsScrollView(spacing: 28) {
            PageTitle(title)
            if !session.isConnected {
                SettingsSection { SettingsRow(title: "Computer offline", subtitle: "Reconnect to load provider settings.") }
            } else if !session.supportsMobileProviderSettings {
                SettingsSection { SettingsRow(title: "Update Mains on your computer", subtitle: "An update is needed to see account, CLI and usage details here.") }
            } else if snapshot == nil && loadError == nil {
                SettingsSection { SettingsRow(title: "Loading provider settings…", loading: true) }
            } else if let loadError {
                SettingsSection {
                    Button { Task { await load() } } label: {
                        SettingsRow(title: "Try again", symbol: "arrow.clockwise", subtitle: loadError)
                    }
                }
            }
            if let snapshot, session.isConnected, session.supportsMobileProviderSettings {
                if provider.showsAccount { account(snapshot) }
                cli(snapshot.cli)
                if provider == .claude {
                    homeCards(.claude)
                    configuration(snapshot)
                }
                if provider.showsUsage { usage(snapshot.usage) }
            } else if provider == .claude {
                homeCards(.claude)
            }
            if provider == .codex {
                #if MAINS_GPT_LIVE
                voice
                #endif
                homeCards(.codex)
            }
        }
        .scrollingNavigationTitle(title)
        .toolbar(.visible, for: .navigationBar)
        .refreshable { await load() }
        .task(id: readKey) { await load() }
        .onChange(of: session.ownership) { _, _ in dismiss() }
    }

    private func account(_ value: MobileProviderSettings) -> some View {
        SettingsSection("Account") {
            if let account = value.account {
                SettingsRow(title: account.title, subtitle: account.detail, value: account.plan)
            } else if value.accountReported || value.cli.installed == false {
                SettingsRow(title: "Not signed in", subtitle: "Sign in on your computer to see account details.")
            } else if !value.enabled {
                SettingsRow(title: "Provider disabled", subtitle: "Enable it in Mains on your computer.")
            } else {
                SettingsRow(title: "Account details unavailable")
            }
        }
        .accessibilityIdentifier("providerAccount")
    }

    private var cliName: String {
        switch provider {
        case .claude: "Claude Code CLI"
        case .codex: "Codex CLI"
        case .copilot: "Copilot CLI"
        case .cursor: "Cursor Agent CLI"
        case .opencode: "OpenCode CLI"
        case .antigravity: "Antigravity CLI"
        }
    }

    private func cli(_ value: MobileProviderSettings.CLI) -> some View {
        SettingsSection("CLI") {
            let version = value.installed == false ? "Not installed" : value.version ?? "Version unknown"
            let updateHint = value.installed == false ? "Install on your computer" : value.updatesWithMains == true ? "Updates with Mains" : nil
            let detail = [value.channel.map { "\($0) channel" }, updateHint].compactMap { $0 }.joined(separator: " · ")
            SettingsRow(title: cliName, subtitle: detail.isEmpty ? nil : detail, value: version)
                .accessibilityIdentifier("providerCLIVersion")
            if value.compatibility == "unsupported" {
                SettingsRow(title: "Update required", subtitle: value.minimumVersion.map { "Mains requires version \($0) or later." })
            } else if value.outdated == true {
                SettingsRow(title: "Update recommended", subtitle: "Update the CLI on your computer.")
            } else if value.compatibility == "newer" {
                SettingsRow(title: "Newer CLI detected", subtitle: "Mains is using forward-compatible mode.")
            }
        }
    }

    private func homeCards(_ feed: HomeCardProvider) -> some View {
        let supported = feed == .claude ? session.supportsClaudeHomeCards : session.supportsHomeCardSettings || session.supportsManagedHomeCardFeed
        return SettingsSection("Home Cards") {
            if supported {
                NavigationLink { HomeCardSettingsView(session: session, provider: feed) } label: {
                    SettingsRow(title: "Sources and generation model", symbol: "chevron.right")
                }
                .accessibilityIdentifier(feed == .codex ? "homeCardSettings" : "claudeHomeCardSettings")
            } else {
                SettingsRow(title: "Home Cards unavailable", subtitle: "Update Mains on your computer.")
            }
        }
    }

    #if MAINS_GPT_LIVE
    private var voice: some View {
        SettingsSection("GPT Live") {
            NavigationLink { VoiceSettingsView(session: session) } label: {
                SettingsRow(title: "Voice", symbol: "chevron.right", value: session.selectedRealtimeVoice?.capitalized)
            }
            .accessibilityIdentifier("voiceSettings")
            NavigationLink { VoiceOrbSettingsView(selection: $voiceOrbStyle) } label: {
                SettingsRow(title: "Orb Style", value: voiceOrbStyle.title)
            }
            .accessibilityIdentifier("voiceOrbSettings")
        }
    }
    #endif

    private func configuration(_ value: MobileProviderSettings) -> some View {
        let selected = ClaudeOutputStyle(rawValue: value.outputStyle ?? "")
        let title = selected.map(styleName) ?? value.outputStyle ?? styleName(.inherited)
        return SettingsSection("Configuration") {
            SettingsPickerRow(title: "Output Style", value: session.savingClaudeOutputStyle ? "Saving…" : title,
                              identifier: "claudeOutputStyle",
                              disabled: !value.enabled || session.savingClaudeOutputStyle || session.claudeOutputStyleNeedsCheck) {
                ForEach(ClaudeOutputStyle.allCases, id: \.self) { style in
                    Button { saveStyle(style) } label: {
                        if style == selected {
                            Label(styleName(style), systemImage: "checkmark")
                        } else { Text(styleName(style)) }
                    }
                }
            }
            if session.claudeOutputStyleNeedsCheck {
                Button { saveStyle() } label: {
                    SettingsRow(title: "Check saved style", symbol: "arrow.clockwise", subtitle: "The previous change couldn’t be confirmed.")
                }
                .accessibilityIdentifier("checkClaudeOutputStyle")
            } else if let styleError {
                SettingsRow(title: "Couldn’t save output style", subtitle: styleError)
            }
        }
    }

    private func styleName(_ style: ClaudeOutputStyle) -> String {
        switch style {
        case .inherited: "Use Claude Code settings"
        case .standard: "Default (standard)"
        default: style.rawValue
        }
    }

    private func usage(_ value: MobileProviderSettings.Usage?) -> some View {
        SettingsSection("Usage") {
            if let value {
                ForEach(Array(value.windows.enumerated()), id: \.offset) { index, window in
                    if let group = window.group, group != "Advanced usage", index == 0 || value.windows[index - 1].group != group {
                        Text(group).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).groupedListRowLayout()
                    }
                    usageWindow(window)
                }
                ForEach(Array((value.spending ?? []).enumerated()), id: \.offset) { _, limit in
                    let label = limit.group.map { "\($0) · \(limit.label)" } ?? limit.label
                    let remaining = limit.usedPercent.map { max(0, min(100, 100 - $0)) }
                    let readout = remaining.map {
                        limit.reached == true ? "Limit reached" : "\($0.formatted(.number.precision(.fractionLength(0))))% left"
                    } ?? "Unlimited"
                    usageRow(label: label, remaining: remaining, readout: readout, amount: limit.amount, resetsAt: limit.resetsAt)
                }
                if let credits = value.resetCredits {
                    let expiry = value.resetCreditsExpireAt.map { Date(timeIntervalSince1970: $0).formatted(date: .abbreviated, time: .omitted) }
                    SettingsRow(title: "Reset credits", subtitle: expiry.map { "Expires \($0)" }, value: "\(credits) available")
                }
                if value.ordinaryUsageAllowed == false {
                    SettingsRow(title: "Advanced usage is temporarily unavailable")
                } else if value.windows.isEmpty && value.spending?.isEmpty != false && value.resetCredits == nil {
                    SettingsRow(title: "Usage unavailable")
                }
            } else {
                SettingsRow(title: "Usage unavailable")
            }
        }
        .accessibilityIdentifier("providerUsage")
    }

    private func usageWindow(_ window: MobileProviderSettings.Usage.Window) -> some View {
        let remaining = max(0, min(100, 100 - window.usedPercent))
        let readout: String
        if provider == .copilot, let used = window.used, let total = window.total {
            readout = "\(max(0, total - used).formatted()) / \(total.formatted())"
        } else { readout = "\(remaining.formatted(.number.precision(.fractionLength(0))))% left" }
        return usageRow(label: window.label, remaining: remaining, readout: readout, amount: nil, resetsAt: window.resetsAt)
    }

    private func usageRow(label: String, remaining: Double?, readout: String, amount: String?, resetsAt: TimeInterval?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(label)
                Spacer(minLength: 12)
                Text(readout).foregroundStyle(.secondary).monospacedDigit()
            }
            if let amount { Text(amount).font(.footnote).foregroundStyle(.secondary).monospacedDigit() }
            if let remaining { ProgressView(value: remaining, total: 100).tint(AppBrand.accent).accessibilityHidden(true) }
            if let reset = resetsAt {
                let date = Date(timeIntervalSince1970: reset)
                let display = Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened)
                    : date.formatted(date: .abbreviated, time: .omitted)
                Text("Resets \(display)").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .groupedListRowLayout()
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        let key = readKey
        guard key.connected, key.supported else { request = nil; snapshot = nil; loadError = nil; return }
        let id = UUID()
        request = id; loadError = nil
        do {
            let value = try await session.readProviderSettings(provider)
            if !Task.isCancelled, id == request, key == readKey { snapshot = value }
        } catch {
            if !Task.isCancelled, id == request, key == readKey { loadError = "Couldn’t load provider settings from your computer." }
        }
    }

    private func saveStyle(_ style: ClaudeOutputStyle? = nil) {
        let owner = session.ownership
        styleError = nil
        Task {
            guard owner == session.ownership else { return }
            do {
                try await session.saveClaudeOutputStyle(style)
                if owner == session.ownership { await load() }
            } catch {
                if owner == session.ownership { styleError = error.localizedDescription }
            }
        }
    }
}

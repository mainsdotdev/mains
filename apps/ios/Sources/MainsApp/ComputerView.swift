import SwiftUI

enum AppAppearance: String, CaseIterable {
    case system, light, dark
    fileprivate var title: LocalizedStringKey {
        switch self { case .system: "System"; case .light: "Day"; case .dark: "Night" }
    }
    var colorScheme: ColorScheme? {
        switch self { case .system: nil; case .light: .light; case .dark: .dark }
    }
    fileprivate var symbol: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max.fill"
        case .dark: "moon.stars.fill"
        }
    }
}

struct ComputerView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    @AppStorage("appearancePreference") private var appearance = AppAppearance.system
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var forget = false
    @State private var pair = false
    @State private var copied = false

    private var descriptor: BackendDescriptor? { session.connectedDescriptor ?? session.pairing?.descriptor }
    private var endpoint: URL? { session.activeEndpoint ?? session.pairing?.endpoints.first }
    private var canRetry: Bool { [.unreachable, .offline, .reconnecting].contains(session.connection) }
    private var needsPairing: Bool { [.unauthorized, .incompatible].contains(session.connection) }

    var body: some View {
        SettingsScrollView(spacing: 32) {
            PageTitle("Settings")
            SettingsSection(session.isDemo ? "Demo Mode" : "Connected computer") {
                if session.isDemo {
                    SettingsRow(title: "Demo Mac",
                                subtitle: "Runs on this iPhone. No AI service is contacted. Demo changes reset when the app restarts.", value: "Demo")
                    Button { pair = true } label: {
                        SettingsRow(title: "Pair a computer", symbol: "chevron.right",
                                    subtitle: "Connect to Mains with a pairing code")
                    }
                } else if session.pairing != nil {
                    computerSummary
                } else {
                    SettingsRow(title: "No computer paired", symbol: "desktopcomputer",
                                subtitle: "Start Mains on your computer, then scan its pairing code.")
                    Button { pair = true } label: {
                        SettingsRow(title: "Scan pairing code", symbol: "chevron.right")
                    }
                }
                if session.pairing != nil {
                    syncRow
                    if canRetry {
                        Button { session.retry() } label: {
                            SettingsRow(title: "Try again", symbol: "wifi", subtitle: "Reconnect to Mains on your computer now")
                        }
                    }
                    if needsPairing {
                        Button { pair = true } label: {
                            SettingsRow(title: "Pair again", symbol: "chevron.right",
                                        subtitle: "Scan a new pairing code from your computer")
                        }
                    }
                    if session.isDemo {
                        Button(role: .destructive) { session.exitDemo(); dismiss() } label: {
                            SettingsRow(title: "Exit Demo Mode", symbol: "rectangle.portrait.and.arrow.right", destructive: true)
                        }
                        .accessibilityIdentifier("exitDemo")
                    }
                }
            }
            if let pairing = session.pairing, !session.isDemo {
                SettingsSection("Connection details") {
                    SettingsRow(title: "Address", subtitle: fallbackAddresses, value: endpoint.map(Self.host) ?? "—")
                    SettingsRow(title: "Mains version", value: descriptor?.appVersion ?? "—")
                    TimelineView(.periodic(from: .now, by: 60)) { timeline in
                        SettingsRow(title: "Paired", subtitle: pairing.pairedAt?.formatted(date: .numeric, time: .standard),
                                    value: pairing.pairedAt.map { compactRelativeAge($0, now: timeline.date) } ?? "—")
                    }
                    Button(role: .destructive) { forget = true } label: {
                        SettingsRow(title: "Forget this computer", symbol: "xmark.circle", destructive: true)
                    }
                    .accessibilityIdentifier("forgetComputer")
                }
            }
            AppearanceSettings(selection: $appearance)
            AppIconSettings()
            if session.pairing != nil && !session.isDemo {
                SettingsSection("Providers") {
                    ForEach(MobileProvider.selectable) { provider in
                        NavigationLink { ProviderSettingsView(session: session, provider: provider) } label: {
                            SettingsRow(title: Provider.name(provider.id), symbol: "chevron.right")
                        }
                        .accessibilityIdentifier("providerSettings-\(provider.id)")
                    }
                }
            }
            if session.canKeepFilesOffline {
                SettingsSection("This phone") {
                    NavigationLink { OfflineFilesSettingsView(session: session) } label: {
                        SettingsRow(title: "Offline files", symbol: "chevron.right", subtitle: "Open or remove files saved on this iPhone")
                    }
                    .accessibilityIdentifier("offlineFilesSettings")
                }
            }
            SettingsSection("Legal & Support") {
                NavigationLink { AIDataSharingSettingsView(session: session) } label: {
                    SettingsRow(title: "AI Data Sharing", symbol: "chevron.right",
                                subtitle: session.isDemo ? "Demo choices are separate from real provider permissions" : "Review or reset provider permissions")
                }
                .accessibilityIdentifier("aiDataSharing")
                externalRow("Privacy Policy", subtitle: "How Mains handles your data", url: "https://mains.dev/privacy")
                externalRow("Terms of Use", subtitle: "Terms for using Mains", url: "https://mains.dev/terms")
                externalRow("Support", symbol: "envelope", subtitle: "Email team@mains.dev",
                            url: "mailto:team@mains.dev?subject=Mains%20Mobile%20Support")
                if session.pairing != nil {
                    Button {
                        UIPasteboard.general.string = diagnostics
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        copied = true
                    } label: {
                        SettingsRow(title: "Copy diagnostics", symbol: "doc.on.doc",
                                    subtitle: "Versions, addresses and the connection’s state, for a bug report",
                                    value: copied ? "Copied" : nil)
                    }
                    .accessibilityIdentifier("copyDiagnostics")
                }
                externalRow("Open Source Licenses",
                            subtitle: "Open-source software used by the app", url: "https://mains.dev/license")
            }
            SettingsFooter(version: Self.appVersion, build: Self.buildNumber)
        }
        .scrollingNavigationTitle("Settings")
        .toolbar(.visible, for: .navigationBar)
        .accessibilityIdentifier("settingsList")
        .alert("Forget this computer?", isPresented: $forget) {
            Button("Cancel", role: .cancel) {}
            Button("Forget", role: .destructive) {
                do { try session.forget(); dismiss() } catch { session.actionError = error.localizedDescription }
            }
        } message: {
            Text("The pairing and everything cached from this computer will be removed from this phone. If the phone is lost, revoke it in Mains on the computer too.")
        }
        .sheet(isPresented: $pair) { NavigationStack { PairingView(session: session) } }
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)); copied = false } catch {}
        }
    }

    private var computerSummary: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(session.pairing?.descriptor.name ?? "Computer").font(.headline.width(.expanded))
                if let connectionHint { Text(connectionHint).font(.footnote).foregroundStyle(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(session.connection.label)
                .font(.subheadline.weight(.medium)).multilineTextAlignment(.trailing)
                .foregroundStyle(statusColor).accessibilityIdentifier("settingsConnectionStatus")
        }
        .groupedListRowLayout()
    }
    private var statusColor: Color {
        if session.isConnected { return .blue }
        if [.unauthorized, .incompatible, .unreachable].contains(session.connection) { return .orange }
        return .secondary
    }
    private var connectionHint: String? {
        switch session.connection {
        case .unreachable: "Make sure your computer is awake and Mains is running. Use the same Wi-Fi, or Tailscale on both devices."
        case .unauthorized: "Mains on your computer no longer accepts this phone. Create a new pairing link there."
        case .incompatible: "One side is on an older Mains. Update Mains on your phone or computer, then try again."
        case .offline: "Chats from the last sync are still here; they update once you’re back online."
        default: nil
        }
    }
    private var fallbackAddresses: String? {
        let alternatives = (session.pairing?.endpoints ?? []).filter { $0 != endpoint }.map(Self.host)
        return alternatives.isEmpty ? nil : "Also " + alternatives.joined(separator: ", ")
    }
    private var syncRow: some View {
        TimelineView(.periodic(from: .now, by: 60)) { timeline in
            let lastSynced = session.lastSyncedAt.map { "Last synced \(compactRelativeAge($0, now: timeline.date))" } ?? "Not synced yet"
            Button { Task { await session.refresh() } } label: {
                SettingsRow(title: session.refreshing ? "Syncing…" : "Sync now", symbol: "arrow.clockwise",
                            subtitle: session.isDemo ? "Refresh the on-device sample conversations" : lastSynced,
                            loading: session.refreshing)
            }
            .disabled(!session.isConnected || session.refreshing)
            .accessibilityIdentifier("syncNow")
        }
    }
    private func externalRow(_ title: String, symbol: String = "arrow.up.right.square", subtitle: String, url: String) -> some View {
        Button {
            guard let destination = URL(string: url) else { return }
            openURL(destination) { accepted in
                if !accepted {
                    session.actionError = title == "Support" ? "Could not open Mail. Email team@mains.dev for support." : "Could not open \(title). Visit \(url) in your browser."
                }
            }
        } label: { SettingsRow(title: title, symbol: symbol, subtitle: subtitle) }
    }
    private static var appVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—" }
    private static var buildNumber: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—" }
    private static var buildVariant: String {
        #if DEBUG
        "development"
        #else
        "production"
        #endif
    }
    private static func host(_ endpoint: URL) -> String {
        guard let parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false), let host = parts.host else { return "—" }
        return host + (parts.port.map { ":\($0)" } ?? "")
    }
    private var diagnostics: String {
        var lines = [
            "Mains iOS \(Self.appVersion) (\(Self.buildVariant), build \(Self.buildNumber)) · protocol \(Wire.protocolVersion)",
            "Phone: \(UIDevice.current.name) · device \(session.pairing?.deviceId ?? "—")",
            "Computer: \(descriptor?.name ?? "not paired") · Mains \(descriptor?.appVersion ?? "—") · protocol \(descriptor.map { String($0.protocolVersion) } ?? "—")",
            "Connection: \(session.connection.label)",
            "Endpoints: \((session.pairing?.endpoints ?? []).map(\.absoluteString).joined(separator: ", "))",
        ]
        if let endpoint { lines.append("Active endpoint: \(endpoint.absoluteString)") }
        lines.append("Paired: \(session.pairing?.pairedAt?.ISO8601Format() ?? "unknown")")
        lines.append("Last synced: \(session.lastSyncedAt?.ISO8601Format() ?? "never")")
        lines.append("At: \(Date().ISO8601Format())")
        return lines.joined(separator: "\n")
    }
}

private struct OfflineFilesSettingsView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    @State private var files: [OfflineFile] = []
    @State private var selection: OfflineFile?
    @State private var error: String?
    @State private var loading = true
    var body: some View {
        Group {
            if files.isEmpty && !loading {
                EmptyStateView(artwork: .documents, title: "No offline files",
                               description: Text("Use Keep Offline in a file’s options to save it here.")).centered
            } else {
                fileList
            }
        }
        .background(Color(.systemBackground))
        .expandedNavigationTitle("Offline files")
        .toolbar(.visible, for: .navigationBar)
        .task(id: session.ownership) { await load() }
        .fullScreenCover(item: $selection, onDismiss: { Task { await load() } }) { file in
            OutputPreviewView(session: session, savedFile: file)
        }
        .onChange(of: session.ownership) { _, _ in selection = nil; files = [] }
        .alert("Couldn’t remove file", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    /// A native list keeps swipe to remove; its rows use the grouped card metrics.
    private var fileList: some View {
        List {
            ForEach(files) { file in
                Button { selection = file } label: { OfflineFileRow(file: file) }
                    .buttonStyle(.plain)
                    .groupedListRowSeparator(visible: file.id != files.last?.id)
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color(.secondarySystemBackground))
                    .swipeActions {
                        Button("Remove", role: .destructive) { Task { await remove(file) } }
                    }
            }
        }
        .scrollContentBackground(.hidden)
        .contentMargins(.horizontal, 20, for: .scrollContent)
        .contentMargins(.top, 8, for: .scrollContent)
    }

    private func load() async {
        let owner = session.ownership
        let saved = await session.savedOfflineFiles()
        if !Task.isCancelled, owner == session.ownership { files = saved; loading = false }
    }

    private func remove(_ file: OfflineFile) async {
        let owner = session.ownership
        do { try await session.removeOffline(file, owner: owner); await load() }
        catch { if owner == session.ownership { self.error = error.localizedDescription } }
    }
}

private struct OfflineFileRow: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let file: OfflineFile
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var detail: String {
        let suffix = (file.name as NSString).pathExtension
        let type = suffix.isEmpty || suffix.count > 10 ? nil : suffix.uppercased()
        let size = ByteCountFormatter.string(fromByteCount: Int64(file.byteSize), countStyle: .file)
        return [type, size].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(decorative: WorkspaceFileArtwork.fileTypeAssetName(for: file.name) ?? "registry-atlas-file")
                .resizable().scaledToFit().foregroundStyle(.secondary)
                .frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                Text(file.name).foregroundStyle(.primary).truncationMode(.middle)
                Text(detail).font(.footnote).foregroundStyle(.secondary)
            }
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            GroupedListRowIcon(symbol: "chevron.right").foregroundStyle(.primary)
        }
        .font(.body).groupedListRowLayout()
        .accessibilityElement(children: .combine)
    }
}

struct HomeCardSettingsView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let provider: HomeCardProvider
    @State private var proposedModel: String?
    @State private var confirmModel = false

    private var preferences: HomeCardPreferences { session.homeCardPreferences }
    private var models: [ModelChoice] { session.models["codex"] ?? [] }

    var body: some View {
        Group {
            if session.supportsManagedHomeCardSettings(for: provider) {
                ManagedHomeCardSettingsEditor(session: session, provider: provider)
            } else if provider == .codex {
                legacySettings
            }
        }
        .expandedNavigationTitle(provider == .codex ? "Codex Home Cards" : "Claude Home Cards")
        .toolbar(.visible, for: .navigationBar)
    }

    private var legacySettings: some View {
        SettingsScrollView {
            SettingsSection {
                Toggle("Show Home Cards in Codex", isOn: Binding(
                    get: { preferences.enabled },
                    set: { enabled in update { $0.enabled = enabled } }
                )).groupedListRowLayout()
            }
            if session.supportsManagedHomeCardFeed {
                SettingsSection {
                    SettingsRow(title: "Managed on the computer",
                                subtitle: "Choose plugins, model, and time zone in Mains Desktop → Settings → Codex.")
                }
            } else {
                SettingsSection("Plugins") {
                    ForEach(HomeCard.Source.allCases, id: \.self) { source in
                        Toggle(isOn: Binding(get: { preferences.sources.contains(source) }, set: { selected in
                            update { settings in
                                settings.sources.removeAll { $0 == source }
                                if selected { settings.sources.append(source) }
                            }
                        })) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(source == .linear ? "Linear" : "Gmail")
                                if let available = session.homeCardSourceAvailable(source) {
                                    Text(available ? "Available" : "Authorization needed")
                                        .font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .groupedListRowLayout()
                        .accessibilityIdentifier("homeCardSource-" + source.rawValue)
                    }
                }
                SettingsSection("Generation model") {
                    Menu {
                        modelOption("Source previews", id: nil)
                        modelOption("Automatic", id: "automatic")
                        ForEach(provider.generationModels(from: models)) { model in modelOption(model.displayName, id: model.id) }
                    } label: {
                        SettingsRow(title: modelName, symbol: "chevron.up.chevron.down",
                                    subtitle: preferences.model == nil
                                        ? "Choose a Codex model to generate card summaries and illustrations."
                                        : "Illustrations appear as they finish and are saved for the next launch.")
                    }
                    .accessibilityIdentifier("homeCardModel")
                }
            }
        }
        .task(id: session.isConnected) {
            if !session.supportsManagedHomeCardFeed { await session.loadModels("codex", force: session.isConnected) }
        }
        .confirmationDialog("Generate Home Cards with Codex?", isPresented: $confirmModel, titleVisibility: .visible) {
            Button("Allow and use model") {
                guard let proposedModel, let backendID = session.pairing?.descriptor.backendId else { return }
                session.grantConsent(providerID: "codex", backendID: backendID)
                update { $0.model = proposedModel }
            }
        } message: {
            Text("Codex receives short previews from your selected plugins to write summaries and create card illustrations.")
        }
    }

    private var modelName: String {
        guard let id = preferences.model else { return String(localized: "Source previews") }
        if id == "automatic" { return String(localized: "Automatic") }
        return models.first { $0.id == id }?.displayName ?? id
    }

    private func modelOption(_ name: String, id: String?) -> some View {
        Button {
            if let id, !session.hasConsent(providerID: "codex") {
                proposedModel = id
                confirmModel = true
            } else {
                update { $0.model = id }
            }
        } label: {
            if id == preferences.model { Label(name, systemImage: "checkmark") }
            else { Text(name) }
        }
    }

    private func update(_ change: (inout HomeCardPreferences) -> Void) {
        var settings = preferences
        change(&settings)
        session.setHomeCardPreferences(settings)
    }
}

private struct ManagedHomeCardSettingsEditor: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let provider: HomeCardProvider
    @State private var saved: ManagedHomeCardSettings?
    @State private var draft: ManagedHomeCardSettings?
    @State private var sources: [HomeCardSourceOption] = []
    @State private var sourcesError = false
    @State private var settingsError: String?
    @State private var loadingSources = false
    @State private var showingPluginPicker = false
    private let languages = ["en", "en-US", "en-GB", "tr", "es", "fr", "de", "it", "pt", "nl", "ru", "hi", "ar", "ja", "ko", "zh-Hans", "zh-Hant"]

    private struct ReadKey: Equatable {
        let owner: Int
        let connected: Bool
        let revision: String?
    }

    private var dirty: Bool { draft != saved }
    private var saving: Bool { session.savingHomeCardSettings(for: provider) }
    private var needsCheck: Bool { session.homeCardSettingsNeedsCheck(for: provider) }
    private var busy: Bool { saving || needsCheck || !session.isConnected }

    var body: some View {
        SettingsScrollView(horizontalInset: 14) {
            if !session.isConnected {
                SettingsSection { SettingsRow(title: "Computer offline", subtitle: "Reconnect to edit Home Cards settings.") }
            }
            if let draft {
                editor(draft)
            } else if session.isConnected && settingsError == nil {
                SettingsSection { ProgressView().frame(maxWidth: .infinity).groupedListRowLayout() }
            }
            if needsCheck || settingsError != nil {
                SettingsSection {
                    if let settingsError { SettingsRow(title: "Home Cards settings", subtitle: settingsError) }
                    if needsCheck {
                        Button("Check save") { Task { await save(nil) } }
                            .groupedListRowLayout().disabled(!session.isConnected || saving)
                    }
                    if !needsCheck, settingsError != nil {
                        Button("Reload settings") { Task { await loadSettings() } }
                            .groupedListRowLayout().disabled(busy)
                    }
                }
            }
            if !needsCheck, dirty, let draft {
                Button { Task { await save(draft) } } label: {
                    Text("Save settings").frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent).tint(Color(uiColor: .systemBlue)).controlSize(.large)
                .disabled(busy)
                .accessibilityIdentifier("saveHomeCardSettings")
            }
        }
        .id(session.ownership)
        .onChange(of: session.ownership) { _, _ in
            saved = nil
            draft = nil
            sources = []
            settingsError = nil
            sourcesError = false
            showingPluginPicker = false
        }
        .sheet(isPresented: $showingPluginPicker) {
            HomeCardPluginPicker(available: sources, selection: Binding(
                get: { draft?.sources ?? [] }, set: { draft?.sources = $0 }
            ), isEditable: !busy, sourceName: sourceName)
        }
        .task(id: ReadKey(owner: session.ownership, connected: session.isConnected, revision: session.homeCardSettingsRevision(for: provider))) {
            if session.isConnected && !dirty && !saving { await loadSettings(preservingDraft: true) }
        }
        .task(id: ReadKey(owner: session.ownership, connected: session.isConnected, revision: nil)) {
            guard session.isConnected else { return }
            async let modelLoad: Void = session.loadModels(provider.rawValue, force: true)
            await loadSources()
            await modelLoad
        }
    }

    private func editor(_ current: ManagedHomeCardSettings) -> some View {
        let hasModel = current.model != nil
        let catalog = session.models[provider.rawValue] ?? []
        let models = provider.generationModels(from: catalog)
        let model = catalog.first { $0.id == current.model }.map(modelLabel) ?? current.model
        let language = current.language ?? "en"
        return Group {
            SettingsSection {
                Toggle(isOn: Binding(get: { current.enabled }, set: { draft?.enabled = $0 })) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Prepare Home Cards")
                        if !hasModel {
                            Text("Choose a model to enable Home Cards.").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                .toggleStyle(.switch).tint(Color(uiColor: .systemBlue))
                .groupedListRowLayout().disabled(busy || !hasModel)
            }
            pluginsSection(current.sources)
            SettingsSection {
                SettingsPickerRow(title: "Generation model",
                                  detail: provider == .codex ? "Codex uses short plugin previews." : "Claude uses short plugin previews.",
                                  value: model ?? String(localized: "Select a model"),
                                  identifier: "homeCardModel", disabled: busy || models.isEmpty) {
                    ForEach(models) { model in
                        Button { draft?.model = model.id } label: {
                            if model.id == current.model { Label(modelLabel(model), systemImage: "checkmark") }
                            else { Text(modelLabel(model)) }
                        }
                    }
                }
            }
            SettingsSection {
                SettingsRow(title: "Time zone", subtitle: "From your computer.", value: current.timeZone)
                SettingsPickerRow(title: "Card language", value: languageName(language), identifier: "homeCardLanguage", disabled: busy) {
                    ForEach(languages, id: \.self) { option in
                        Button { draft?.language = option } label: {
                            if option == language { Label(languageName(option), systemImage: "checkmark") }
                            else { Text(languageName(option)) }
                        }
                    }
                }
            }
        }
    }

    private func modelLabel(_ model: ModelChoice) -> String {
        provider == .claude ? model.label(for: provider.rawValue) : model.displayName
    }

    private func pluginsSection(_ selected: [HomeCard.Source]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SettingsSection("Plugins") {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Connected plugins")
                        Spacer(minLength: 8)
                        Button { showingPluginPicker = true } label: {
                            HStack(spacing: 6) {
                                Text("\(selected.count)/\(ManagedHomeCardSettings.sourceLimit)").monospacedDigit()
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                            }
                            .font(.subheadline.weight(.medium))
                        }
                        .buttonStyle(.glass).buttonBorderShape(.capsule).controlSize(.regular)
                        .disabled(busy || (sources.isEmpty && selected.isEmpty))
                        .accessibilityLabel("Choose connected plugins")
                        .accessibilityValue("\(selected.count) of \(ManagedHomeCardSettings.sourceLimit) selected")
                        .accessibilityIdentifier("homeCardPluginPicker")
                    }
                    if selected.isEmpty {
                        if sources.isEmpty && !sourcesError {
                            Text(loadingSources ? "Checking plugin connections…" : "No connected plugins available")
                                .font(.footnote).foregroundStyle(.secondary)
                        } else if !sources.isEmpty {
                            Text("Choose up to five plugins.").font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        HomeCardPluginLayout(spacing: 8) {
                            ForEach(selected, id: \.self) { id in
                                Text(sourceName(id)).font(.footnote.weight(.medium))
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .background(.primary.opacity(0.08), in: .capsule)
                            }
                        }
                        .padding(.bottom, 4)
                    }
                }
                .groupedListRowLayout()
            }
            Button { Task { await loadSources() } } label: {
                Label(sourcesError ? "Retry plugin list" : "Refresh plugins", systemImage: "arrow.clockwise")
                    .font(.subheadline)
            }
            .buttonStyle(.glass).buttonBorderShape(.capsule).controlSize(.regular)
            .disabled(loadingSources || busy)
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    private func sourceName(_ id: HomeCard.Source) -> String {
        if let known = sources.first(where: { $0.id == id }) { return known.name }
        if id == .linear { return "Linear" }
        if id == .gmail { return "Gmail" }
        return String(localized: "Unavailable plugin")
    }

    private func languageName(_ code: String) -> String { Locale.current.localizedString(forIdentifier: code) ?? code }

    private func loadSettings(preservingDraft: Bool = false) async {
        do {
            let current = try await session.readHomeCardSettings(for: provider)
            guard !Task.isCancelled, !preservingDraft || !dirty else { return }
            saved = current
            draft = current
            settingsError = nil
        } catch {
            if !Task.isCancelled, session.isConnected { settingsError = error.localizedDescription }
        }
    }

    private func loadSources() async {
        guard !loadingSources else { return }
        loadingSources = true
        defer { loadingSources = false }
        do { sources = try await session.listHomeCardSources(for: provider); sourcesError = false }
        catch { if !Task.isCancelled { sourcesError = true } }
    }

    private func save(_ settings: ManagedHomeCardSettings?) async {
        let owner = session.ownership
        settingsError = nil
        do {
            try await session.saveHomeCardSettings(settings, for: provider)
            guard owner == session.ownership else { return }
            // Re-read the current settings after a receipt, which can acknowledge an older save.
            saved = nil
            draft = nil
            await loadSettings()
        } catch {
            if owner == session.ownership { settingsError = error.localizedDescription }
        }
    }
}

private struct HomeCardPluginLayout: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(for: subviews, width: proposal.width)
        return CGSize(width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, frames(for: subviews, width: proposal.width)) {
            subview.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                          anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(for subviews: Subviews, width: CGFloat?) -> [CGRect] {
        let limit = width ?? .infinity
        let proposal = ProposedViewSize(width: limit.isFinite ? limit : nil, height: nil)
        var origin = CGPoint.zero
        var rowHeight: CGFloat = 0

        return subviews.map { subview in
            let size = subview.sizeThatFits(proposal)
            if origin.x > 0 && origin.x + size.width > limit {
                origin = CGPoint(x: 0, y: origin.y + rowHeight + spacing)
                rowHeight = 0
            }
            let frame = CGRect(origin: origin, size: size)
            origin.x = frame.maxX + spacing
            rowHeight = max(rowHeight, size.height)
            return frame
        }
    }
}

private struct HomeCardPluginPicker: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @Environment(\.dismiss) private var dismiss
    let available: [HomeCardSourceOption]
    @Binding var selection: [HomeCard.Source]
    let isEditable: Bool
    let sourceName: (HomeCard.Source) -> String

    private var unavailable: [HomeCard.Source] { selection.filter { id in !available.contains { $0.id == id } } }

    var body: some View {
        let unavailable = self.unavailable
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !available.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("\(selection.count) of \(ManagedHomeCardSettings.sourceLimit) selected")
                                .font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                                .padding(.horizontal, 4)
                            GroupedListSection {
                                ForEach(available) { source in
                                    choice(source.id, title: source.name)
                                        .groupedListRowSeparator(visible: source.id != available.last?.id)
                                }
                            }
                        }
                    }
                    if !unavailable.isEmpty {
                        GroupedListSection("Unavailable") {
                            ForEach(unavailable, id: \.self) { id in
                                choice(id, title: sourceName(id))
                                    .groupedListRowSeparator(visible: id != unavailable.last)
                            }
                        }
                    }
                }
                .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 24)
            }
            .navigationTitle("Select plugins")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private func choice(_ id: HomeCard.Source, title: String) -> some View {
        let selected = selection.contains(id)
        return Button {
            if selected { selection.removeAll { $0 == id } }
            else if selection.count < ManagedHomeCardSettings.sourceLimit { selection.append(id) }
        } label: {
            HStack {
                Text(title)
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? Color(uiColor: .systemBlue) : .secondary)
                    .accessibilityHidden(true)
            }
            .groupedListRowLayout()
        }
        .buttonStyle(.plain)
        .disabled(!isEditable || (!selected && selection.count >= ManagedHomeCardSettings.sourceLimit))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct AIDataSharingSettingsView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    @State private var revokePermission: Permission?
    @State private var revokeBackendID: String?
    @State private var reset = false
    private let providers = MobileProvider.selectable.map(\.id)

    private struct Permission: Identifiable {
        let providerID: String
        var scope: AIDataConsentScope = .messages

        var isVoice: Bool { scope == .microphoneAudio }
        var title: String { isVoice ? "GPT Live" : Provider.name(providerID) }
        var subtitle: String { isVoice ? "Microphone audio · OpenAI" : Provider.recipient(providerID) }
        var promptStatus: String { isVoice ? "Ask before starting" : "Ask before sending" }
        var id: String { isVoice ? "consent-gpt-live" : "consent-" + providerID }
    }

    private var permissions: [Permission] {
        var list = providers.map { Permission(providerID: $0) }
        #if MAINS_GPT_LIVE
        if session.pairing != nil, !session.isDemo {
            list.append(Permission(providerID: "codex", scope: .microphoneAudio))
        }
        #endif
        return list
    }

    private func isAllowed(_ permission: Permission) -> Bool {
        session.hasConsent(providerID: permission.providerID, scope: permission.scope)
    }

    var body: some View {
        SettingsScrollView {
            Text(session.isDemo ? "Demo Mode stays on this iPhone. These demo choices never grant permission to share data with a real AI service. Mains asks separately after pairing a computer." : "Mains asks for permission for each computer and AI provider. GPT Live asks separately before sharing microphone audio with OpenAI. These choices are stored on this phone.")
                .font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4)
            SettingsSection(session.isDemo ? "Demo providers" : "This computer") {
                ForEach(permissions) { permission in
                    if isAllowed(permission) {
                        Button {
                            revokeBackendID = session.pairing?.descriptor.backendId
                            revokePermission = permission
                        } label: {
                            SettingsRow(title: permission.title, subtitle: session.isDemo ? "Demo only · Tap to reset" : permission.subtitle + " · Tap to revoke", value: session.isDemo ? "Demo" : "Allowed")
                        }
                        .accessibilityIdentifier(permission.id)
                    } else {
                        SettingsRow(title: permission.title, subtitle: session.isDemo ? "On-device sample data" : permission.subtitle, value: session.isDemo ? "Not tried yet" : permission.promptStatus)
                            .accessibilityIdentifier(permission.id)
                    }
                }
            }
            if permissions.contains(where: isAllowed) {
                SettingsSection {
                    Button(role: .destructive) {
                        revokeBackendID = session.pairing?.descriptor.backendId
                        reset = true
                    } label: { SettingsRow(title: "Reset all permissions", destructive: true) }
                        .accessibilityIdentifier("resetAIDataPermissions")
                }
            }
        }
        .expandedNavigationTitle("AI Data Sharing")
        .toolbar(.visible, for: .navigationBar)
        .confirmationDialog(session.isDemo ? "Reset the \(revokePermission?.title ?? "AI") demo disclosure?" : "Revoke \(revokePermission?.title ?? "AI") permission?", isPresented: Binding(
            get: { revokePermission != nil }, set: { if !$0 { revokePermission = nil } }), titleVisibility: .visible, presenting: revokePermission) { permission in
                let backend = revokeBackendID
                Button(session.isDemo ? "Reset" : "Revoke", role: .destructive) {
                    if let backend { session.revokeConsent(providerID: permission.providerID, backendID: backend, scope: permission.scope) }
                    revokePermission = nil
                }
                Button("Cancel", role: .cancel) { revokePermission = nil }
            } message: { permission in
                if session.isDemo {
                    Text("The demo disclosure will appear again. Real provider permissions stay separate.")
                } else if permission.isVoice {
                    Text("Mains will ask again before sharing your microphone audio with OpenAI. Any active GPT Live call will end.")
                } else {
                    Text("Mains will ask again before sending requests to \(permission.title).")
                }
            }
        .confirmationDialog(session.isDemo ? "Reset all demo choices?" : "Reset all AI permissions?", isPresented: $reset, titleVisibility: .visible) {
            Button("Reset", role: .destructive) {
                if let backend = revokeBackendID { session.revokeAllConsents(backendID: backend) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text(session.isDemo ? "Show the demo disclosures again. Real provider permissions stay separate." : "Mains will ask again before sending messages to AI providers or starting GPT Live.") }
    }
}

private struct AppearanceSettings: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @Binding var selection: AppAppearance
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        SettingsSection("Appearance") {
            layout {
                ForEach(AppAppearance.allCases, id: \.self) { option in
                    let selected = selection == option
                    let shape = RoundedRectangle(cornerRadius: 18)
                    Button {
                        guard !selected else { return }
                        selection = option
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    } label: {
                        VStack(spacing: 9) {
                            Image(systemName: option.symbol)
                                .font(.title2.weight(.medium))
                                .foregroundStyle(selected ? AppBrand.accent : Color(.secondaryLabel))
                                .accessibilityHidden(true)
                            Text(option.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                        }
                        .padding(.vertical, 12)
                        .frame(maxWidth: .infinity, minHeight: 86)
                        .background(selected ? AppBrand.accent.opacity(0.14) : Color(.tertiarySystemBackground), in: shape)
                        .overlay {
                            shape.strokeBorder(selected ? AppBrand.accent : Color(.separator), lineWidth: selected ? 1.5 : 1)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                        .overlay(alignment: .topTrailing) {
                            if selected {
                                Image(systemName: "checkmark.circle.fill").font(.caption.weight(.semibold))
                                    .foregroundStyle(AppBrand.accent).padding(8)
                                    .allowsHitTesting(false).accessibilityHidden(true)
                            }
                        }
                        .contentShape(shape)
                    }
                    .buttonStyle(ChatPressStyle())
                    .accessibilityHint(option == .system ? Text("Follows the iPhone’s appearance setting") : Text(""))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("appearance-" + option.rawValue)
                }
            }
            .padding(12)
        }
    }
}

private struct AppIconSettings: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @Environment(\.scenePhase) private var scenePhase
    @State private var selectedName = UIApplication.shared.alternateIconName
    @State private var changing = false
    @State private var changeError: String?

    private enum Choice: String, CaseIterable {
        case `default`, bridge, atlas, mate

        var title: String { rawValue.capitalized }
        var alternateName: String? { self == .default ? nil : rawValue }
    }

    var body: some View {
        SettingsSection("App Icon") {
            HStack(alignment: .top, spacing: 4) {
                ForEach(Choice.allCases, id: \.self) { choice in
                    let selected = choice.alternateName == selectedName
                    Button { changeIcon(to: choice) } label: {
                        VStack(spacing: 6) {
                            Image("app-icon-preview-\(choice.rawValue)")
                                .resizable().scaledToFit()
                                .frame(maxWidth: 54)
                                .padding(3)
                                .overlay {
                                    RoundedRectangle(cornerRadius: 16)
                                        .strokeBorder(.blue, lineWidth: 2)
                                        .opacity(selected ? 1 : 0)
                                }
                                .accessibilityHidden(true)
                            Text(choice.title)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(selected ? Color.blue : .primary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                        }
                        .frame(maxWidth: .infinity)
                        .contentShape(Rectangle())
                    }
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("appIcon-\(choice.rawValue)")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 14)
            .disabled(!UIApplication.shared.supportsAlternateIcons)
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            if phase == .active { selectedName = UIApplication.shared.alternateIconName }
        }
        .alert("Couldn’t change the app icon", isPresented: Binding(
            get: { changeError != nil }, set: { if !$0 { changeError = nil } }
        )) {} message: {
            Text(changeError ?? "")
        }
    }

    private func changeIcon(to choice: Choice) {
        let application = UIApplication.shared
        guard application.supportsAlternateIcons, !changing, choice.alternateName != application.alternateIconName else { return }
        changing = true
        Task { @MainActor in
            do {
                try await application.setAlternateIconName(choice.alternateName)
            } catch {
                changeError = error.localizedDescription
            }
            selectedName = application.alternateIconName
            changing = false
        }
    }
}

struct SettingsRow: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: String
    var symbol: String? = nil
    var subtitle: String? = nil
    var value: String? = nil
    var destructive = false
    var loading = false
    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).foregroundStyle(destructive ? .red : .primary)
                if let subtitle { Text(subtitle).font(.footnote).foregroundStyle(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            if let value {
                Text(value).foregroundStyle(.secondary).multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
            } else if loading {
                SkeletonLine(width: 48, height: 11).accessibilityLabel("Loading value…")
            } else if let symbol {
                GroupedListRowIcon(symbol: symbol).foregroundStyle(destructive ? .red : .primary)
            }
        }
        .font(.body).groupedListRowLayout()
        .accessibilityElement(children: .combine)
    }
}

struct SettingsPickerRow<Options: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: LocalizedStringKey
    var detail: LocalizedStringKey? = nil
    let value: String
    let identifier: String
    let disabled: Bool
    @ViewBuilder let options: Options

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Menu {
                options
            } label: {
                HStack(spacing: 6) {
                    Text(value).multilineTextAlignment(.trailing).foregroundStyle(.secondary)
                    GroupedListRowIcon(symbol: "chevron.up.chevron.down")
                }
                .frame(minHeight: 44).contentShape(.rect)
            }
            .menuIndicator(.hidden).disabled(disabled)
            .accessibilityLabel(title).accessibilityValue(value).accessibilityIdentifier(identifier)
        }
        .groupedListRowLayout()
    }
}

struct SettingsSection<Content: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    private let title: LocalizedStringKey?
    private let content: Content

    init(_ title: LocalizedStringKey? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        GroupedListSection(title) {
            Group(subviews: content) { rows in
                ForEach(rows) { row in
                    row.groupedListRowSeparator(visible: row.id != rows.last?.id)
                }
            }
        }
    }
}

struct SettingsScrollView<Content: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    var spacing: CGFloat = 26
    var horizontalInset: CGFloat = 20
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing) { content }
                .padding(.horizontal, horizontalInset).padding(.top, 8).padding(.bottom, 24)
        }
        .background(Color(.systemBackground))
        .navigationHeaderFade()
        .buttonStyle(.plain)
    }
}

private struct SettingsFooter: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let version: String
    let build: String
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var visible = false
    @State private var showsJapanese = false

    private struct SignLight {
        var level = 1.0
        var sweep: CGFloat = 0
    }

    private var animates: Bool { visible && scenePhase == .active && !reduceMotion }
    private var red: Color {
        colorScheme == .dark
            ? Color(red: 1, green: 0.33, blue: 0.38)
            : Color(red: 0.73, green: 0.08, blue: 0.16)
    }

    var body: some View {
        VStack(spacing: 20) {
            Text("App Version \(version) (\(build))")
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("settingsAppVersion")

            Button {
                showsJapanese.toggle()
            } label: {
                neonSign.frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            }
            .accessibilityLabel(showsJapanese ? "東京から生中継" : "Live from Tokyo")
            .accessibilityHint("Switches the language")
            .accessibilityIdentifier("settingsTokyoSign")
            .onScrollVisibilityChange(threshold: 0.6) { visible = $0 }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16)
        .task(id: animates ? Optional(showsJapanese) : nil) { try? await waitForNextLanguage() }
    }

    @ViewBuilder private var neonSign: some View {
        let japanese = showsJapanese
        let glow = Self.sign(japanese: japanese, animated: !reduceMotion)
            .foregroundStyle(red)
            .shadow(color: red.opacity(0.5), radius: 4)
            .shadow(color: red.opacity(0.26), radius: 14)
        if reduceMotion {
            glow
        } else {
            glow.keyframeAnimator(initialValue: SignLight(), trigger: showsJapanese) { content, light in
                content
                    .overlay {
                        GeometryReader { geometry in
                            let beamWidth = geometry.size.width * 0.55
                            LinearGradient(colors: [.clear, .cyan.opacity(0.75), .white.opacity(0.85), .clear],
                                           startPoint: .leading, endPoint: .trailing)
                                .frame(width: beamWidth)
                                .offset(x: (geometry.size.width + beamWidth) * light.sweep - beamWidth)
                        }
                        .mask(alignment: .center) { Self.sign(japanese: japanese, animated: true) }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    }
                    .opacity(light.level)
            } keyframes: { _ in
                KeyframeTrack(\.level) {
                    LinearKeyframe(0.62, duration: 0.14)
                    CubicKeyframe(1, duration: 0.46)
                }
                KeyframeTrack(\.sweep) {
                    MoveKeyframe(0)
                    LinearKeyframe(1, duration: 0.6)
                }
            }
        }
    }

    nonisolated private static func sign(japanese: Bool, animated: Bool) -> some View {
        ZStack {
            lettering("LIVE FROM", "TOKYO").opacity(japanese ? 0 : 1)
            lettering("東京から", "生中継").opacity(japanese ? 1 : 0)
        }
        .animation(animated ? .easeInOut(duration: 0.6) : nil, value: japanese)
    }

    nonisolated private static func lettering(_ line: String, _ headline: String) -> some View {
        VStack(spacing: 3) {
            Text(verbatim: line).font(.caption.weight(.medium).monospaced()).tracking(2.5)
            Text(verbatim: headline).font(.title2.weight(.medium).width(.expanded)).tracking(1.6)
        }
    }

    private func waitForNextLanguage() async throws {
        guard animates else { return }
        // Start a fresh countdown after either a tap or an automatic change.
        try await Task.sleep(for: .seconds(showsJapanese ? 2.5 : 4))
        try Task.checkCancellation()
        showsJapanese.toggle()
    }
}

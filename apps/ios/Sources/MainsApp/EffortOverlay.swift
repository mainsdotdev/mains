import SwiftUI

enum ComposerPicker: Hashable {
    case model, runOptions, target
}

struct ComposerPickerSourceFrames: PreferenceKey {
    static let defaultValue: [ComposerPicker: CGRect] = [:]
    static func reduce(value: inout [ComposerPicker: CGRect], nextValue: () -> [ComposerPicker: CGRect]) {
        value.merge(nextValue()) { _, next in next }
    }
}

extension View {
    func composerPickerSource(_ picker: ComposerPicker) -> some View {
        background(alignment: .center) {
            GeometryReader { geometry in
                Color.clear.preference(key: ComposerPickerSourceFrames.self, value: [picker: geometry.frame(in: .global)])
            }
        }
    }

    func composerPickers(model: Binding<Bool>, options: Binding<Bool>, target: Binding<Bool> = .constant(false), session: BackendSession,
                         context: ComposerContext?, withinPane: Bool = false) -> some View {
        modifier(ComposerPickers(model: model, options: options, target: target, session: session, context: context, withinPane: withinPane))
    }
}

private struct ComposerPickers: ViewModifier {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @Binding var model: Bool
    @Binding var options: Bool
    @Binding var target: Bool
    let session: BackendSession
    let context: ComposerContext?
    let withinPane: Bool
    @Environment(\.conversationPaneVisible) private var paneVisible

    func body(content: Content) -> some View {
        let picker: ComposerPicker? = model ? .model : options ? .runOptions : target ? .target : nil
        content
            .onChange(of: paneVisible) { _, visible in
                if withinPane && !visible { model = false; options = false }
            }
            .overlayPreferenceValue(ComposerPickerSourceFrames.self) { sourceFrames in
                if let picker, let context {
                    ComposerPickerPanel(picker: picker, sourceFrame: sourceFrames[picker] ?? .zero,
                                        currentSourceFrame: { sourceFrames[picker] ?? .zero },
                                        close: { dismiss(picker) }) { close, closing in
                        switch picker {
                        case .model: EffortOverlayView(session: session, context: context, closing: closing, close: close)
                        case .runOptions: RunOptionsSheet(session: session, context: context, closing: closing, close: close)
                        case .target: HomeTargetPicker(session: session, context: context, closing: closing, close: close)
                        }
                    }
                    .id("\(picker):\(session.ownership):\(context.providerId):\(context.spaceID ?? ""):\(context.runID ?? "")")
                    .ignoresSafeArea(withinPane ? [] : .container)
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                }
            }
    }

    private func dismiss(_ picker: ComposerPicker) {
        switch picker {
        case .model: model = false
        case .runOptions: options = false
        case .target: target = false
        }
    }
}

private struct ComposerPickerPanel<PanelContent: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let picker: ComposerPicker
    let sourceFrame: CGRect
    let currentSourceFrame: () -> CGRect
    let close: () -> Void
    @ViewBuilder let panelContent: (@escaping () -> Void, Bool) -> PanelContent
    @State private var panelSize = CGSize.zero
    @State private var revealed = false
    @State private var appeared = false
    @State private var closing = false
    @State private var returnFrame = CGRect.zero
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    private var backdropColor: Color { Color(white: colorScheme == .dark ? 0.015 : 0.88) }
    private var isSettingsPanel: Bool { picker == .model || picker == .runOptions }
    // Keep the feathered edge outside the settings header, including the leading provider logo.
    private var feather: CGFloat { isSettingsPanel ? 16 : 24 }
    private var dimming: Double {
        guard isSettingsPanel, revealed else { return 0 }
        return colorScheme == .dark ? 0.20 : 0.10
    }
    private var transition: Animation {
        reduceMotion ? .easeOut(duration: 0.12) : .spring(response: 0.36, dampingFraction: 0.94)
    }
    private func requestClose() {
        guard !closing else { return }
        returnFrame = currentSourceFrame()
        closing = true
        withAnimation(transition, completionCriteria: .logicallyComplete) {
            revealed = false
        } completion: {
            close()
        }
    }
    var body: some View {
        GeometryReader { geometry in
            let panelWidth = min(520, geometry.size.width)
            let availableHeight = max(1, geometry.size.height - 36)
            let panelHeight = min(panelSize.height, availableHeight)
            let center = CGPoint(x: geometry.size.width / 2,
                                 y: max(panelHeight / 2 + 24, geometry.size.height - 12 - panelHeight / 2))
            let frame = geometry.frame(in: .global)
            let target = closing ? returnFrame : sourceFrame
            let origin = target.isEmpty ? CGPoint(x: center.x, y: center.y + 60)
                : CGPoint(x: target.midX - frame.minX, y: target.midY - frame.minY)
            let initialScale = target.isEmpty ? 0.3 : min(0.8, max(0.18, target.width / max(1, panelWidth)))
            ZStack {
                Color.black.opacity(dimming).contentShape(.rect)
                    .onTapGesture(perform: requestClose).accessibilityHidden(true)
                ScrollView(.vertical) {
                    panelContent(requestClose, closing)
                        .frame(width: panelWidth)
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { panelSize = $0 }
                }
                    .scrollIndicators(.hidden)
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollDismissesKeyboard(.never)
                    .frame(width: panelWidth, height: panelSize.height > 0 ? panelHeight : availableHeight)
                    .background(alignment: .center) {
                        Group {
                            if reduceTransparency { RoundedRectangle(cornerRadius: 36).fill(backdropColor).padding(.horizontal, 16) }
                            else {
                                Rectangle().fill(isSettingsPanel ? Material.regular : Material.ultraThin)
                                    .overlay { backdropColor.opacity(isSettingsPanel ? 0.96 : 0.93) }
                                    .mask { RoundedRectangle(cornerRadius: 44).padding(feather).blur(radius: feather) }
                                    .padding(-44)
                            }
                        }.allowsHitTesting(false).accessibilityHidden(true)
                    }
                    .scaleEffect(reduceMotion || revealed ? 1 : initialScale)
                    .offset(x: reduceMotion || revealed ? 0 : origin.x - center.x,
                            y: reduceMotion || revealed ? 0 : origin.y - center.y)
                    .opacity(revealed ? 1 : 0)
                    .position(center)
                    .allowsHitTesting(revealed && !closing)
                    .accessibilityHidden(!revealed || closing)
            }
        }
        .onAppear {
            // Visibility must not depend on measuring an invisible background.
            guard !appeared else { return }
            appeared = true
            DispatchQueue.main.async {
                guard !closing else { return }
                withAnimation(transition) { revealed = true }
            }
        }
        .tint(.primary)
        .accessibilityAction(.escape, requestClose)
    }
}

private struct EffortOverlayView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let context: ComposerContext
    let closing: Bool
    let close: () -> Void
    @State private var showingProviders = false
    @State private var controlsHeight: CGFloat = 0
    @State private var targets: [ConversationHandoff]?
    @State private var handoffError: String?
    @State private var requestConsent: ConsentContext?
    @State private var consentTarget: ConversationHandoff?
    @State private var switching: String?
    @State private var reload = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    private var source: Conversation? {
        guard let id = context.runID, let run = session.conversations.first(where: { $0.id == id }),
              session.supportsHandoff(run) else { return nil }
        return run
    }
    private var draftTargets: [Space] {
        guard context.allowsDraftProviderChange else { return [] }
        var seen: Set<String> = [context.providerId]
        return session.draftSpaces(mode: context.mode).filter { seen.insert($0.providerId).inserted }
    }
    private var providerRequest: Int? {
        guard showingProviders, let source, switching != nil || session.handoffBlocker(source) == nil else { return nil }
        return reload
    }
    @State private var selectingModel = false
    @State private var pendingModel: ModelChoice?
    @State private var pendingSettings: ComposerSettings?
    @State private var showingModelSave = false
    private var settings: ComposerSettings { context.settings(session) }
    private var selected: ModelChoice? { context.model(session) }
    private var presentedModel: ModelChoice? { pendingModel ?? selected }
    private var presentedSettings: ComposerSettings { pendingSettings ?? settings }
    private var models: [ModelChoice] { session.models[context.providerId] ?? [] }
    private var modelSelectionBlocked: Bool { closing || selectingModel || context.saving(session) || !session.isConnected || session.sending }
    var body: some View {
        Group {
            if showingProviders, source != nil || context.allowsDraftProviderChange {
                providerPage(source)
                    .frame(minHeight: controlsHeight, alignment: .top)
            } else {
                controls
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { controlsHeight = $0 }
            }
        }
        .task { await session.loadModels(context.providerId) }
        .task(id: providerRequest) {
            guard providerRequest != nil, let source else { return }
            targets = nil
            handoffError = nil
            do { targets = try await session.handoffTargets(source.id) }
            catch { if !Task.isCancelled { handoffError = error.localizedDescription } }
        }
        .sheet(item: $requestConsent) { consent in
            ConsentView(context: consent) {
                guard let destination = consentTarget, destination.providerId == consent.providerID,
                      session.pairing?.descriptor.backendId == consent.backendID,
                      session.canManageConversation(destination.runID, action: .handoff(destination)) else { return }
                session.grantConsent(providerID: consent.providerID, backendID: consent.backendID)
                apply(destination)
            }
        }
        .task(id: pendingModel?.id) {
            showingModelSave = false
            guard let pendingID = pendingModel?.id, selectingModel else { return }
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            if pendingModel?.id == pendingID && selectingModel && !closing { showingModelSave = true }
        }
    }
    private var controls: some View {
        VStack(spacing: 12) {
            modelHeader.padding(.horizontal, 20)
            ModelEffortPicker(providerID: context.providerId, models: models, model: presentedModel,
                              settings: presentedSettings, loading: context.modelsLoading(session),
                              enabled: !modelSelectionBlocked, saving: context.saving(session),
                              showingModelSave: showingModelSave, error: session.modelErrors[context.providerId],
                              canRetry: session.isConnected, retry: { Task { await session.loadModels(context.providerId, force: true) } },
                              selectModel: chooseModel,
                              updateEffort: { context.save($0, session: session) })
            SettingsRecoveryNotice(session: session, runID: context.runID)
        }
    }
    private var modelHeader: some View {
        ComposerPickerHeader(title: "Model & effort", closeID: "closeEffortOverlay", close: close)
            .overlay(alignment: .leading) {
                if source != nil || !draftTargets.isEmpty {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { showingProviders = true }
                    } label: {
                        HStack(spacing: 3) {
                            ProviderMark(id: context.providerId, size: 22)
                            Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(ProviderMark.tint(context.providerId, scheme: scheme))
                        }.frame(width: 48, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(ChatPressStyle())
                    .disabled(modelSelectionBlocked)
                    .accessibilityLabel("Switch provider")
                    .accessibilityValue(Provider.name(context.providerId))
                    .accessibilityIdentifier("handoffHeader")
                }
            }
    }

    private func providerPage(_ run: Conversation?) -> some View {
        VStack(spacing: 12) {
            ComposerPickerHeader(title: "Switch provider", closeID: "closeEffortOverlay", close: close)
                .overlay(alignment: .leading) {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { showingProviders = false }
                    } label: {
                        Image(systemName: "chevron.left").font(.body.weight(.medium)).frame(width: 44, height: 44).contentShape(.rect)
                    }
                    .buttonStyle(ChatPressStyle()).accessibilityLabel("Back").accessibilityIdentifier("handoffBack")
                }.padding(.horizontal, 20)
            VStack(spacing: 0) {
                providerRow(context.providerId, current: true)
                if let run {
                    ForEach(targets ?? []) { destination in
                        Button { choose(destination) } label: { providerRow(destination.providerId, current: false) }
                            .buttonStyle(ChatPressStyle())
                            .accessibilityIdentifier("handoff-" + destination.providerId)
                            .disabled(modelSelectionBlocked || switching != nil || !session.canManageConversation(run.id, action: .handoff(destination)))
                    }
                } else {
                    ForEach(draftTargets) { space in
                        Button { switchDraft(to: space) } label: { providerRow(space.providerId, current: false) }
                            .buttonStyle(ChatPressStyle())
                            .accessibilityIdentifier("draftProvider-" + space.providerId)
                            .disabled(modelSelectionBlocked)
                    }
                }
            }.padding(.horizontal, 28)
            if let run { status(run).padding(.horizontal, 32) }
            else if let handoffError { Text(handoffError).foregroundStyle(.secondary).padding(.horizontal, 32) }
        }
        .font(.footnote).multilineTextAlignment(.center)
        .padding(.bottom, 18)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func status(_ run: Conversation) -> some View {
        if let reason = session.handoffBlocker(run), switching == nil {
            Text(reason).foregroundStyle(.secondary)
        } else if let handoffError {
            Text(handoffError).foregroundStyle(.secondary)
            Button("Try again") { self.handoffError = nil; reload += 1 }
        } else if targets == nil {
            ProgressView().controlSize(.small).accessibilityLabel("Loading providers")
        } else if targets?.isEmpty == true {
            Text("No other providers are ready for this chat.").foregroundStyle(.secondary)
        } else {
            Text("Your next message continues this chat with the selected provider.").foregroundStyle(.secondary)
        }
    }

    private func providerRow(_ provider: String, current: Bool) -> some View {
        HStack(spacing: 12) {
            ProviderMark(id: provider, size: 22)
            Text(Provider.name(provider)).font(.body.weight(current ? .semibold : .regular))
            Spacer()
            if current { Image(systemName: "checkmark").font(.body.weight(.semibold)) }
            if switching == provider { ProgressView().controlSize(.small) }
        }
        .padding(.horizontal, 14).frame(minHeight: 52)
        .background(current ? Color.primary.opacity(0.065) : .clear, in: .rect(cornerRadius: 17))
        .contentShape(.rect)
        .accessibilityElement(children: .combine).accessibilityAddTraits(current ? .isSelected : [])
    }

    private func switchDraft(to space: Space) {
        guard let sourceID = context.spaceID, !modelSelectionBlocked else { return }
        do {
            try session.switchDraftProvider(from: sourceID, to: space.id, mode: context.mode,
                                            workspaceID: context.workspaceID, collectionID: context.projectID)
        } catch { handoffError = error.localizedDescription }
    }

    private func choose(_ destination: ConversationHandoff) {
        guard !closing, let backendID = session.pairing?.descriptor.backendId,
              session.canManageConversation(destination.runID, action: .handoff(destination)) else { return }
        if session.hasConsent(providerID: destination.providerId) { apply(destination) }
        else {
            consentTarget = destination
            requestConsent = ConsentContext(backendID: backendID, providerID: destination.providerId, isDemo: session.isDemo, isHandoff: true)
        }
    }

    private func apply(_ destination: ConversationHandoff) {
        let owner = session.ownership
        switching = destination.providerId
        handoffError = nil
        Task {
            defer { switching = nil }
            do { try await session.manageConversation(destination.runID, action: .handoff(destination)) }
            catch {
                guard owner == session.ownership else { return }
                if session.pendingConversationAction?.status == .uncertain { close() }
                else { handoffError = error.localizedDescription }
            }
        }
    }

    private func chooseModel(_ candidate: ModelChoice) {
        guard !modelSelectionBlocked, let model = models.first(where: { $0.id == candidate.id }) else { return }
        var next = settings; next.select(model, provider: context.providerId)
        guard next != settings else { return }
        let owner = session.ownership
        selectingModel = true; pendingModel = model; pendingSettings = next
        Task {
            guard owner == session.ownership else { return }
            defer { if owner == session.ownership { selectingModel = false; pendingModel = nil; pendingSettings = nil } }
            do { try await context.commit(next, session: session) }
            catch { if owner == session.ownership { session.actionError = error.localizedDescription } }
        }
    }
}

struct ModelEffortPicker: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let providerID: String
    let models: [ModelChoice]
    let model: ModelChoice?
    let settings: ComposerSettings
    let loading: Bool
    let enabled: Bool
    var saving = false
    var showingModelSave = false
    var storedEffortOnly = false
    var compactWheel = false
    var error: String?
    let canRetry: Bool
    let retry: () -> Void
    let selectModel: (ModelChoice) -> Void
    let updateEffort: (ComposerSettings) -> Void
    @State private var preview: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .title2) private var modelRowHeight: CGFloat = 52
    @ScaledMetric(relativeTo: .subheadline) private var effortCaptionHeight: CGFloat = 24
    @ScaledMetric(relativeTo: .body) private var effortControlHeight: CGFloat = 76

    private var kind: EffortControlKind {
        .resolve(provider: providerID, levels: model?.supportedEffortLevels ?? [], storedEffortOnly: storedEffortOnly)
    }
    private var showsCaption: Bool {
        switch kind {
        case .slider, .list: model != nil
        default: false
        }
    }
    private var effort: String {
        ComposerSettings.effortLabel(settings.effort(provider: providerID, model: model), provider: providerID)
    }

    var body: some View {
        let rowHeight = compactWheel ? modelRowHeight * 0.75 : modelRowHeight
        VStack(spacing: 10) {
            ComposerModelWheel(models: models, selectedID: model?.id ?? settings.model,
                               pendingModel: model, providerID: providerID, loading: loading, enabled: enabled,
                               rowHeight: rowHeight, reduceMotion: reduceMotion, onSelect: selectModel)
                .frame(maxWidth: .infinity).frame(height: rowHeight * (dynamicTypeSize.isAccessibilitySize ? 1.8 : 3))
                .composerWheelFade()
                .padding(.horizontal, 16)
            if let error {
                HStack {
                    Text(error).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    Button("Try again", action: retry).font(.caption.weight(.semibold)).disabled(!canRetry)
                }.padding(.horizontal, 28)
            }
            VStack(spacing: 6) {
                HStack {
                    Text("Effort").foregroundStyle(.secondary)
                    Spacer()
                    Text(preview ?? effort).opacity(showingModelSave ? 0.5 : 1)
                        .accessibilityValue(showingModelSave ? "Saving model" : "")
                }.font(.subheadline).padding(.horizontal, 28).frame(height: effortCaptionHeight)
                    .opacity(showsCaption ? 1 : 0).accessibilityHidden(!showsCaption)
                ZStack {
                    if let model {
                        EffortControlPanel(providerID: providerID, model: model, settings: settings, baseKind: kind,
                                           canInteract: enabled, saving: saving, expanded: true,
                                           expandedControlHeight: effortControlHeight, onPreview: { preview = $0 }, onChange: updateEffort)
                    } else if loading {
                        SkeletonLine(width: 224, height: 34).accessibilityLabel("Loading effort options…")
                    }
                }
                .frame(height: effortControlHeight + 16)
            }
            .frame(height: effortCaptionHeight + 6 + effortControlHeight + 16)
        }
        .onChange(of: model?.id) { _, _ in preview = nil }
    }
}

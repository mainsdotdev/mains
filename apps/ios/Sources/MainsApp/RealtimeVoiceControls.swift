import SwiftUI

extension EnvironmentValues {
    @Entry var voiceSurfaceVisible = true
    @Entry var voiceReduceMotionPreview = false
}

extension VoicePresentation {
    static let animation = Animation.easeInOut(duration: 0.38)
    var title: String { self == .focus ? String(localized: "Focus") : String(localized: "Conversation") }
    var alternate: VoicePresentation { self == .focus ? .conversation : .focus }
}

enum VoiceOrbStyle: String, CaseIterable {
    case water, cloud, sphere, aurora
    static let storageKey = "voiceOrbStyle"

    var title: String {
        switch self {
        case .water: String(localized: "Water")
        case .cloud: String(localized: "Cloud")
        case .sphere: String(localized: "Sphere")
        case .aurora: String(localized: "Aurora")
        }
    }

    fileprivate var shaderFunction: ShaderFunction {
        switch self {
        case .water: ShaderLibrary.voiceWater
        case .cloud: ShaderLibrary.voiceCloud
        case .sphere: ShaderLibrary.voiceSphere
        case .aurora: ShaderLibrary.voiceAurora
        }
    }

    fileprivate func flowSpeed(energy: Double) -> Double {
        let desktopSpeed = 0.4 + energy * 4.2
        return switch self {
        case .water: 1.1 + energy * 8.4
        case .cloud: desktopSpeed
        case .sphere: desktopSpeed * 2.0
        case .aurora: desktopSpeed * 2.4
        }
    }
}

enum VoiceOrbColor: String, CaseIterable {
    case theme, blue, violet, rose, amber, mint
    static let storageKey = "voiceOrbColor"

    var title: String {
        switch self {
        case .theme: String(localized: "Theme")
        case .blue: String(localized: "Blue")
        case .violet: String(localized: "Violet")
        case .rose: String(localized: "Rose")
        case .amber: String(localized: "Amber")
        case .mint: String(localized: "Mint")
        }
    }

    // Keep the fixed palettes in step with desktop's voice-orb-colors.ts.
    fileprivate var palette: VoiceOrbPalette {
        switch self {
        case .theme: VoiceOrbPalette(0x2257CC, 0xB9CDF9, 0xEEF3FD, 0xBE93DC, 0xA5DEB6)
        case .blue: VoiceOrbPalette(0x245CDD, 0x9ABBFC, 0xF1F6FF, 0x79D5D2, 0xBEA4F3)
        case .violet: VoiceOrbPalette(0x7C3AED, 0xCCB8F9, 0xF9F5FF, 0x93BFF2, 0xF2A8CE)
        case .rose: VoiceOrbPalette(0xDC435C, 0xF2ACBB, 0xFFF1F4, 0xF3B878, 0xAAAFE9)
        case .amber: VoiceOrbPalette(0xD97706, 0xF5C987, 0xFFF8E7, 0xF28F91, 0xF7DC86)
        case .mint: VoiceOrbPalette(0x078569, 0x8BDCC2, 0xEFFFF7, 0xA3C9F5, 0xF5DFA0)
        }
    }
}

private struct VoiceOrbPalette {
    let deep: Shader.Argument
    let soft: Shader.Argument
    let light: Shader.Argument
    let secondary: Shader.Argument
    let tertiary: Shader.Argument

    init(_ deep: UInt32, _ soft: UInt32, _ light: UInt32, _ secondary: UInt32, _ tertiary: UInt32) {
        self.deep = Self.rgb(deep)
        self.soft = Self.rgb(soft)
        self.light = Self.rgb(light)
        self.secondary = Self.rgb(secondary)
        self.tertiary = Self.rgb(tertiary)
    }

    private static func rgb(_ hex: UInt32) -> Shader.Argument {
        .float3(Float(hex >> 16) / 255, Float((hex >> 8) & 0xff) / 255, Float(hex & 0xff) / 255)
    }
}

struct VoiceStartButton: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let context: ComposerContext
    var workspaceRequired: () -> Void = {}
    var onCreated: ((String) -> Void)? = nil
    @State private var consent: ConsentRequest?
    @State private var approved: Destination?
    @State private var starting: Destination?
    @Environment(\.mainPaneCovered) private var mainPaneCovered

    private struct Destination: Equatable {
        let owner: Int
        let runID: String?
        let spaceID: String?
        let mode: String
        let workspaceID: String?
        let mateID: String?
    }

    private struct ConsentRequest: Identifiable {
        let context: ConsentContext
        let destination: Destination
        var id: String { context.id }
    }

    private var destination: Destination {
        Destination(owner: session.ownership, runID: context.runID, spaceID: context.spaceID,
                    mode: context.mode, workspaceID: context.workspaceID, mateID: context.mate?.id)
    }
    private var availability: BackendSession.VoiceStartAvailability {
        guard !mainPaneCovered, ComposerDictation.shared.owner == nil, !context.saving(session) else { return .unavailable }
        return session.voiceStartAvailability(runID: context.runID, spaceID: context.spaceID, mode: context.mode,
                                              mate: context.mate, workspaceID: context.workspaceID)
    }

    /// Matches the desktop composer's Microphone icon on its 24-unit grid.
    static var icon: Image {
        Image(size: CGSize(width: 20, height: 20)) { context in
            var path = Path()
            for (x, top) in [(4, 10), (8, 9), (12, 4), (16, 7), (20, 10)] {
                path.move(to: CGPoint(x: x, y: top))
                path.addLine(to: CGPoint(x: x, y: 24 - top))
            }
            // Center the larger waveform inside the existing 20-point toolbar image.
            context.translateBy(x: -1, y: -1)
            context.scaleBy(x: 22.0 / 24, y: 22.0 / 24)
            context.stroke(path, with: .color(.black), style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }.renderingMode(.template)
    }

    var body: some View {
        Group {
            if context.providerId == "codex", !session.isDemo, !session.voice.ownsCall {
                Button(action: prepare) {
                    Self.icon
                }
                .disabled(availability == .unavailable)
                .accessibilityLabel("Start GPT Live")
                .accessibilityIdentifier("startVoice")
            }
        }
        .onChange(of: destination) { _, _ in consent = nil; approved = nil; starting = nil }
        .onChange(of: session.voice.runID) { _, id in
            guard let id, let starting, starting == destination, starting.runID == nil else { return }
            if let mateID = starting.mateID {
                guard session.voiceMate?.id == mateID else { return }
            } else {
                guard session.voiceMate == nil, session.voiceSpaceID == starting.spaceID else { return }
            }
            self.starting = nil
            onCreated?(id)
        }
        .sheet(item: $consent, onDismiss: resumeAfterConsent) { request in
            ConsentView(context: request.context) {
                guard request.destination == destination, request.context.backendID == session.pairing?.descriptor.backendId else { return }
                session.grantConsent(providerID: request.context.providerID, backendID: request.context.backendID, scope: request.context.scope)
                approved = request.destination
            }
        }
    }

    private func prepare() {
        switch availability {
        case .unavailable: return
        case .workspaceRequired: workspaceRequired()
        case .mateHostUpdateRequired:
            session.actionError = "Update Mains on your computer to start a new Mate voice chat. You can also start voice from an existing chat."
        case .modeHostUpdateRequired:
            session.actionError = "Update Mains on your computer to start a new voice chat in this mode."
        case .ready:
            guard let backendID = session.pairing?.descriptor.backendId else { return }
            if session.hasConsent(providerID: "codex", scope: .microphoneAudio) { begin() }
            else {
                consent = ConsentRequest(context: ConsentContext(backendID: backendID, providerID: "codex", scope: .microphoneAudio),
                                         destination: destination)
            }
        }
    }

    private func resumeAfterConsent() {
        let approved = self.approved
        self.approved = nil
        if approved == destination { begin() }
    }

    private func begin() {
        let destination = destination
        Task {
            guard destination == self.destination, availability == .ready else { return }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            starting = destination
            await session.startVoice(runID: destination.runID, spaceID: destination.spaceID, mode: destination.mode,
                                     mate: context.mate, workspaceID: destination.workspaceID)
        }
    }
}

private struct VoiceComposerOrbBounds: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct VoicePresentationLayer: ViewModifier {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let voice: RealtimeVoiceController
    let presented: Bool
    @AppStorage(VoiceOrbStyle.storageKey) private var style = VoiceOrbStyle.water
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.voiceReduceMotionPreview) private var reduceMotionPreview
    @Environment(\.conversationPaneVisible) private var paneVisible
    @Environment(\.voiceSurfaceVisible) private var surfaceVisible

    func body(content: Content) -> some View {
        let motionAllowed = !reduceMotion && !reduceMotionPreview
        let showsOrb = presented && voice.showsOrb
        let presentation = voice.presentation
        content.overlayPreferenceValue(VoiceComposerOrbBounds.self) { bounds in
            GeometryReader { geometry in
                let focusedSize = max(80, min(geometry.size.width * 0.70, geometry.size.height * 0.72, 300))
                let compactBounds = bounds.map { geometry[$0] }
                let focused = presentation == .focus || compactBounds == nil
                let size = focused ? focusedSize : VoiceComposerOrbSpace.diameter
                let center = if !focused, let compactBounds {
                    CGPoint(x: compactBounds.midX, y: compactBounds.midY)
                } else { CGPoint(x: geometry.size.width / 2, y: geometry.size.height / 2) }
                if showsOrb {
                    Button { voice.presentation = voice.presentation.alternate } label: {
                        VoiceOrb(voice: voice, size: focusedSize)
                            .environment(\.voiceSurfaceVisible, surfaceVisible && paneVisible)
                            .scaleEffect(size / focusedSize)
                            .frame(width: size, height: size)
                            .contentShape(.circle)
                            .accessibilityHidden(true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(voice.orbStatusLabel)
                    .accessibilityValue(Text("\(presentation.title), \(style.title)"))
                    .accessibilityHint(presentation == .focus ? Text("Show the conversation") : Text("Switch to Focus"))
                    .accessibilityIdentifier("voiceOrb")
                    .position(center)
                    .animation(motionAllowed ? VoicePresentation.animation : nil, value: focused)
                    .transition(.asymmetric(insertion: .identity, removal: motionAllowed ? .scale(scale: 0.16).combined(with: .opacity) : .opacity))
                }
            }
            .animation(.easeInOut(duration: motionAllowed ? 0.17 : 0.10), value: showsOrb)
        }
    }
}

struct VoiceComposerOrbSpace: View {
    static let diameter: CGFloat = 104
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let voice: RealtimeVoiceController
    let presented: Bool

    var body: some View {
        if presented && voice.showsOrb {
            Color.clear.frame(width: Self.diameter, height: Self.diameter)
                .anchorPreference(key: VoiceComposerOrbBounds.self, value: .bounds) { $0 }
                .allowsHitTesting(false).accessibilityHidden(true)
                .padding(.bottom, 12)
        }
    }
}

private extension RealtimeVoiceController {
    var showsOrb: Bool { phase == .connecting || phase == .connected }

    var orbStatusLabel: LocalizedStringKey {
        switch phase {
        case .connecting: "Connecting voice chat"
        case .connected: muted ? "Voice chat, microphone muted" : "Voice chat connected"
        case .ending: "Ending voice chat"
        case .stopFailed: "Ending voice chat could not be confirmed"
        case .idle, .error: "Voice chat"
        }
    }
}

struct VoiceOrb: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let voice: RealtimeVoiceController
    var size: CGFloat = 104
    @AppStorage(VoiceOrbStyle.storageKey) private var style = VoiceOrbStyle.water
    @AppStorage(VoiceOrbColor.storageKey) private var color = VoiceOrbColor.theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.voiceSurfaceVisible) private var surfaceVisible
    @Environment(\.voiceReduceMotionPreview) private var reduceMotionPreview
    @State private var visible = false
    @State private var envelope = VoiceOrbEnvelope()

    var body: some View {
        let connecting = voice.phase == .connecting
        let connected = voice.phase == .connected
        let waitingDiameter = min(size, 24)
        let motionAllowed = !reduceMotion && !reduceMotionPreview
        let moving = visible && surfaceVisible && motionAllowed && scenePhase == .active
        let artwork = TimelineView(.animation(minimumInterval: ProcessInfo.processInfo.isLowPowerModeEnabled ? 1.0 / 15 : 1.0 / 30,
                                              paused: !moving)) { timeline in
            let time = timeline.date.timeIntervalSinceReferenceDate
            let frame = moving ? envelope.sample(input: voice.muted ? 0 : voice.inputLevel, output: voice.outputLevel,
                                                time: time, style: style) : VoiceOrbFrame()
            VoiceOrbArtwork(style: style, size: size, color: color, frame: frame)
                .opacity(connecting && moving ? 0.84 + 0.16 * cos(time * .pi / 0.8) : 1)
        }
        .frame(width: size, height: size)

        Group {
            if motionAllowed, size > waitingDiameter {
                let growth = size - waitingDiameter
                artwork.keyframeAnimator(initialValue: connected ? CGFloat(1) : 0, trigger: connected) { content, progress in
                    let diameter = waitingDiameter + progress * growth
                    content.scaleEffect(diameter / size)
                        .frame(width: min(diameter, size), height: min(diameter, size))
                } keyframes: { current in
                    if connected {
                        CubicKeyframe(1 + 0.05 * size / growth, duration: 0.16, startVelocity: 0, endVelocity: 0)
                        CubicKeyframe(1, duration: 0.09, startVelocity: 0, endVelocity: 0)
                    } else {
                        MoveKeyframe(current)
                    }
                }
            } else {
                let diameter = connected ? size : waitingDiameter
                artwork.scaleEffect(diameter / size).frame(width: diameter, height: diameter)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(voice.orbStatusLabel)
        .accessibilityValue(style.title)
        .accessibilityIdentifier("voiceOrb")
        .onAppear { visible = true }.onDisappear { visible = false }
    }
}

struct VoiceOrbArtwork: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let style: VoiceOrbStyle
    let size: CGFloat
    let color: VoiceOrbColor
    var frame = VoiceOrbFrame()
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let palette = color.palette
        let shading: [Shader.Argument] = style == .water
            ? [.float(colorScheme == .dark ? 1 : 0), .float(color == .theme ? 0 : 1)]
            : [palette.secondary, palette.tertiary]
        Rectangle().fill(.white)
            .colorEffect(Shader(function: style.shaderFunction, arguments: [
                .float2(Float(size), Float(size)), .float(frame.flow),
                .float(frame.levels.x), .float(frame.levels.y), palette.deep, palette.soft, palette.light
            ] + shading))
            .frame(width: size, height: size)
    }
}

struct VoiceOrbFrame {
    var levels = SIMD2<Float>.zero
    var flow: Float = 0
}

@MainActor private final class VoiceOrbEnvelope {
    private var previous: TimeInterval?
    private var input = 0.0
    private var output = 0.0
    private var flow = 0.0
    func sample(input targetInput: Double, output targetOutput: Double, time: TimeInterval, style: VoiceOrbStyle) -> VoiceOrbFrame {
        let elapsed = min(0.1, max(0, time - (previous ?? time - 1.0 / 30)))
        previous = time
        // Match the React orb's fast speech attack and softer release.
        input += (targetInput - input) * (1 - exp(-elapsed / (targetInput > input ? 0.05 : 0.22)))
        output += (targetOutput - output) * (1 - exp(-elapsed / (targetOutput > output ? 0.05 : 0.22)))
        // Integrate velocity so both speakers accelerate the shader without
        // jumping its position on syllables.
        flow += elapsed * style.flowSpeed(energy: max(input, output))
        return VoiceOrbFrame(levels: SIMD2(Float(input), Float(output)), flow: Float(flow))
    }
}

struct VoiceCallDock: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let visibleRunID: String?
    var preparingHere = false
    let open: (String) -> Void
    private var voice: RealtimeVoiceController { session.voice }
    var body: some View {
        if voice.ownsCall, voice.runID == nil && !preparingHere || voice.runID != nil && voice.runID != visibleRunID || voice.phase == .stopFailed {
            HStack(spacing: 8) {
                Button { if let id = voice.runID { open(id) } } label: {
                    HStack(spacing: 8) {
                        VoiceOrb(voice: voice, size: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(voice.phase == .stopFailed ? "End call to reconnect" : "GPT Live").font(.footnote.weight(.semibold))
                            Text(voice.label).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.disabled(voice.runID == nil).accessibilityIdentifier("openVoiceConversation")
                if voice.phase == .connected {
                    Button { voice.toggleMute() } label: {
                        Image(systemName: voice.muted ? "mic.slash.fill" : "mic.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel(voice.muted ? "Unmute microphone" : "Mute microphone").accessibilityIdentifier("dockMuteVoice")
                }
                Button { Task { await voice.stop() } } label: {
                    Image(systemName: voice.phase == .stopFailed ? "arrow.clockwise" : "phone.down.fill")
                        .frame(width: 44, height: 44).foregroundStyle(.red)
                }.disabled(voice.phase == .ending).accessibilityLabel(voice.phase == .stopFailed ? "Retry ending voice chat" : "End voice chat")
                    .accessibilityIdentifier("dockEndVoice")
            }
            .buttonStyle(.plain).padding(.horizontal, 8).padding(.vertical, 4)
            .modifier(GlassSurface(radius: 26)).padding(.horizontal, 12).padding(.vertical, 4)
        }
        if let pending = session.pendingVoiceConversation, pending.uncertain {
            ChatNotice(title: "Voice conversation unconfirmed", message: "Check delivery before starting another conversation.", symbol: "exclamationmark.circle", warning: true) {
                Button(session.checkingVoiceConversation ? "Checking…" : "Check delivery") {
                    let owner = session.ownership
                    Task {
                        do { let id = try await session.checkVoiceConversation(); if owner == session.ownership { open(id) } }
                        catch { if owner == session.ownership { session.actionError = error.localizedDescription } }
                    }
                }.disabled(!session.isConnected || session.checkingVoiceConversation).accessibilityIdentifier("checkVoiceConversation")
            }
        }
    }
}

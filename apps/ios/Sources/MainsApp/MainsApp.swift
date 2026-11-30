import SwiftUI
import Network

extension EnvironmentValues {
    @Entry var launchIntroVisible = false
}

enum AppFeatures {
    // The v1 target never compiles or links the live voice module.
    #if MAINS_GPT_LIVE
    static let gptLiveEnabled = true
    #else
    static let gptLiveEnabled = false
    #endif
}

@main
struct MainsApp: App {
    @State private var session = BackendSession(storage: NativeStorage())
    @State private var showsLaunchIntro = true
    @Environment(\.scenePhase) private var scenePhase
    private let monitor = NWPathMonitor()

    var body: some Scene {
        WindowGroup {
            #if DEBUG && MAINS_GPT_LIVE
            if CommandLine.arguments.contains("--voice-preview") { VoiceAppearancePreview() }
            else { application }
            #else
            application
            #endif
        }
    }

    private var application: some View {
        RootView(session: session, showsLaunchIntro: $showsLaunchIntro)
            .tint(.primary)
            .task {
#if MAINS_GPT_LIVE
                if AppFeatures.gptLiveEnabled {
                    session.voice.makeMedia = { NativeRealtimeVoiceMedia() }
                    session.voice.onConnectedFeedback = VoiceCallSounds.playOpening
                    session.voice.onClosing = VoiceCallSounds.playClosing
                }
#endif

                session.setActive(scenePhase == .active)
                monitor.pathUpdateHandler = { path in
                    Task { @MainActor in session.setOnline(path.status == .satisfied) }
                }
                monitor.start(queue: DispatchQueue(label: "dev.mains.ios.network"))
                await session.restore()
            }
            .onChange(of: scenePhase) { _, phase in
                // System alerts, including the app-icon confirmation, briefly make the scene inactive.
                switch phase {
                case .active: session.setActive(true)
                case .inactive: break
                case .background: session.setActive(false)
                @unknown default: session.setActive(false)
                }
            }
    }
}

struct RootView: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    private enum PairingPresentation: Hashable, Identifiable {
        case home, homeWithZoom, link

        var id: Self { self }
    }

    @Bindable var session: BackendSession
    @Binding var showsLaunchIntro: Bool
    @AppStorage("appearancePreference") private var appearance = AppAppearance.system
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var pairingTransition
    @State private var incomingLink = ""
    @State private var pairingPresentation: PairingPresentation?

    var body: some View {
        AppShell(session: session, openPairing: {
            incomingLink = ""
            pairingPresentation = reduceMotion ? .home : .homeWithZoom
        }, pairingTransition: pairingTransition).id(session.pairing?.deviceId)
        .environment(\.launchIntroVisible, showsLaunchIntro)
        .allowsHitTesting(!showsLaunchIntro)
        .accessibilityHidden(showsLaunchIntro)
        .overlay {
            if showsLaunchIntro {
                LaunchIntro(preferredScheme: appearance.colorScheme, finish: finishLaunchIntro)
                    .transition(.opacity)
            }
        }
        .onOpenURL { url in
            finishLaunchIntro(false)
            incomingLink = url.absoluteString
            if pairingPresentation == nil { pairingPresentation = .link }
        }
        .sheet(item: $pairingPresentation) { presentation in
            let pairing = NavigationStack {
                PairingView(session: session, incomingLink: $incomingLink, showsCompletion: presentation != .link)
            }
            if presentation == .homeWithZoom {
                pairing.navigationTransition(.zoom(sourceID: HomeView.pairingButtonID, in: pairingTransition))
            } else {
                pairing
            }
        }
        .alert("Mains", isPresented: Binding(get: { session.actionError != nil }, set: { if !$0 { session.actionError = nil } })) {
            Button("OK", role: .cancel) { session.actionError = nil }
        } message: { Text(session.actionError ?? "") }
        .preferredColorScheme(appearance.colorScheme)
    }

    private func finishLaunchIntro(_ animated: Bool) {
        guard showsLaunchIntro else { return }
        withAnimation(animated ? .easeOut(duration: 0.14) : nil) {
            showsLaunchIntro = false
        }
    }
}

struct ConnectionPill: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let action: () -> Void
    private var status: String { session.isDemo ? "Demo" : session.connection.label.replacingOccurrences(of: "…", with: "") }
    private var tone: Color {
        [.unauthorized, .incompatible, .unreachable].contains(session.connection) ? .orange : Color(.secondaryLabel)
    }
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Circle().fill(tone).frame(width: 6, height: 6).accessibilityHidden(true)
                Text(status).fontWeight(.semibold).contentTransition(.opacity).layoutPriority(1)
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
            }
            .font(.caption).foregroundStyle(Color(.secondaryLabel)).lineLimit(1)
            .padding(.horizontal, 12).frame(minHeight: 36)
            .modifier(GlassSurface(radius: 18))
            .padding(.vertical, 4).contentShape(.rect)
        }
        .buttonStyle(ChatPressStyle())
        .accessibilityLabel(status).accessibilityHint("Opens Settings")
        .accessibilityIdentifier("connectionPill")
    }
}

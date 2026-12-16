import SwiftUI

struct HomeView: View {
    static let composerBottomInset: CGFloat = 8
    static let pairingButtonID = "homePairingButton"

    private struct CardComposer {
        let card: HomeCard
        let draft: ConversationDraft
    }

    private struct CardDeparture {
        let id = UUID()
        let owner: Int
        let spaceID: String?
        let cardID: String
        let cards: [HomeCard]
    }

    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let sidebarControl: SidebarControl
    let openComputer: () -> Void
    let openPairing: () -> Void
    let pairingTransition: Namespace.ID
    let onCreated: (String) -> Void
    @State private var targetPicker = false
    @State private var modelSheet = false
    @State private var optionsSheet = false
    @State private var consent: ConsentContext?
    @State private var composerFocused = false
    @State private var cardComposerFocus: Bool?
    @State private var cardComposer: CardComposer?
    @State private var deckControl = HomeDeckControl()
    @State private var cardDeparture: CardDeparture?
    @State private var cardsRevealed = false
    @State private var workspaceToast = ActionToast()
    #if MAINS_GPT_LIVE
    private var preparingVoice: Bool {
        session.voice.ownsCall && session.voice.runID == nil && session.voiceMate == nil && session.voiceSpaceID == space?.id
    }
    #endif
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.launchIntroVisible) private var launchIntroVisible
    @ScaledMetric(relativeTo: .title) private var greetingFontSize: CGFloat = 25
    private var space: Space? { session.selectedSpace }
    private var workspaceID: String? { space.flatMap { session.homeTargets[$0.id]?.workspaceID } }
    private var activeDeparture: CardDeparture? {
        guard let cardDeparture, cardDeparture.owner == session.ownership, cardDeparture.spaceID == space?.id else { return nil }
        return cardDeparture
    }
    private var displayedCards: [HomeCard] { activeDeparture?.cards ?? session.visibleHomeCards }
    private var shouldRevealCards: Bool { !launchIntroVisible && !displayedCards.isEmpty }
    private var showsGreeting: Bool {
        guard let space else { return false }
        return session.isConnected && !session.homeDraft(for: space.id).hasContent
    }

    var body: some View {
        VStack(spacing: 0) {
            #if MAINS_GPT_LIVE
            if !preparingVoice { homeContent }
            #else
            homeContent
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(alignment: .center) { KeyboardDismissBackground(color: Color(.systemBackground)) }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { sidebarControl }
                .sharedBackgroundVisibility(.hidden)
            if cardComposer != nil || (deckControl.isOpen && !displayedCards.isEmpty) {
                ToolbarItem(placement: .topBarTrailing) {
                    if cardComposer != nil {
                        Button("Close card", systemImage: "xmark", action: closeSelectedCard)
                            .accessibilityIdentifier("homeCardCloseDraft")
                    } else {
                        Button("Collapse Home Cards", systemImage: "chevron.down") { deckControl.close() }
                            .accessibilityIdentifier("homeCardsCollapse")
                    }
                }
            }
            if session.isDemo || session.pairing != nil && !session.isConnected {
                ToolbarItem(placement: .principal) {
                    ConnectionPill(session: session, action: openComputer)
                        .transition(.opacity)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: session.connection)
                }.sharedBackgroundVisibility(.hidden)
            }
            #if MAINS_GPT_LIVE
            if let space {
                ToolbarItem(placement: .topBarTrailing) {
                    VoiceStartButton(session: session, context: ComposerContext(space: space),
                                     workspaceRequired: showWorkspaceRequired, onCreated: onCreated)
                        .id(space.id)
                }
            }
            #endif
        }
        .composerInset(preservesReaderViewport: false, composerFocused: space == nil ? nil : composerFocused) { editorExpanded in
            if let space {
                let cardDraft = cardComposer?.draft
                HomeComposerArea(session: session, space: space, targetPicker: $targetPicker, modelSheet: $modelSheet,
                                 optionsSheet: $optionsSheet, consent: $consent, editorExpanded: editorExpanded,
                                 cardDraft: cardDraft,
                                 onWorkspaceRequired: showWorkspaceRequired, focusChanged: { composerFocused = $0 },
                                 focusRequest: cardComposerFocus, isCurrent: { cardComposer?.draft === cardDraft }, onCreated: { id in
                    closeSelectedCard()
                    onCreated(id)
                })
                    .id(space.id)
                    .transition(reduceMotion ? .identity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        #if MAINS_GPT_LIVE
        .modifier(VoicePresentationLayer(voice: session.voice, presented: preparingVoice))
        #endif
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: space != nil)
        .actionToastHost(workspaceToast)
        .composerPickers(model: $modelSheet, options: $optionsSheet, target: $targetPicker, session: session,
                         context: space.map { ComposerContext(space: $0, cardDraft: cardComposer != nil) })
        .onChange(of: session.ownership) { _, _ in resetCardPresentation(); targetPicker = false; workspaceToast.dismiss() }
        .onChange(of: space?.id) { _, _ in
            resetCardPresentation()
            targetPicker = false
            composerFocused = false
            workspaceToast.dismiss()
        }
        .onChange(of: space?.mode) { _, _ in resetCardPresentation(); targetPicker = false; workspaceToast.dismiss() }
        .onChange(of: space?.providerId) { _, _ in resetCardPresentation(); workspaceToast.dismiss() }
        .onChange(of: session.homeCardPreferences) { _, _ in resetCardPresentation() }
        .onChange(of: displayedCards.isEmpty) { _, empty in if empty { resetCardPresentation() } }
        .onChange(of: targetPicker) { _, presented in if presented { workspaceToast.dismiss() } }
        .onDisappear {
            closeSelectedCard()
            cardDeparture = nil
        }
        .task(id: shouldRevealCards) {
            guard shouldRevealCards else { cardsRevealed = false; return }
            guard !cardsRevealed else { return }
            do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.36)) { cardsRevealed = true }
        }
        .task(id: "\(space?.providerId ?? ""):\(session.isConnected)") {
            if let space { await session.loadModels(space.providerId, force: true) }
        }
    }

    private func showWorkspaceRequired() {
        let hasWorkspace = session.workspaces.contains { $0.id == workspaceID && $0.isReplica != true }
        let text: LocalizedStringResource = hasWorkspace
            ? "Workspace folder unavailable. Choose another."
            : "Choose a workspace to start"
        workspaceToast.show(text, warning: true) { [picker = $targetPicker] in picker.wrappedValue = true }
    }

    @ViewBuilder private var homeContent: some View {
        if session.pairing == nil {
            UnpairedHomeArea(session: session, pair: openPairing, pairingTransition: pairingTransition)
        } else if let selectedCard = cardComposer?.card {
            let currentCard = session.visibleHomeCards.first {
                $0.id == selectedCard.id && $0.contentVersion == selectedCard.contentVersion
            } ?? selectedCard
            ScrollView {
                ExpandedHomeCard(card: currentCard, prepareDraft: nil, showsAction: false)
                    .background(alignment: .center) { HomeCardSurface() }
                    .frame(maxWidth: 520)
                    .padding(.horizontal, 22)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
            .accessibilityIdentifier("homeCardDraftReference")
        } else if !displayedCards.isEmpty || showsGreeting {
            homeDeck
        } else {
            Spacer(minLength: 20)
            if space == nil && !session.connection.isBusy {
                EmptyStateView(artwork: .spaces, title: "Choose a space",
                               description: Text("Open the sidebar to choose where to start."))
            }
            Spacer(minLength: 20)
        }
    }

    private var homeDeck: some View {
        let draftSpaceID: String? = space.flatMap { space in
            let draft = session.homeDraft(for: space.id)
            return draft.text.isEmpty && !draft.hasContent && !draft.isSending ? space.id : nil
        }
        let markDone: ((HomeCard) -> Bool)?
        if let provider = space.flatMap({ HomeCardProvider(rawValue: $0.providerId) }),
           session.supportsManagedHomeCardFeed(for: provider) {
            markDone = { card in completeCard(card, for: provider) }
        } else {
            markDone = nil
        }
        return HomeCardsDeck(cards: displayedCards, cardsRevealed: cardsRevealed, departingCardID: activeDeparture?.cardID,
                             control: deckControl, composerFocused: composerFocused, canPrepareDraft: draftSpaceID != nil,
                             markDone: markDone, prepareDraft: { card in
            if let draftSpaceID { prepareCardDraft(card, spaceID: draftSpaceID) }
        }, greeting: { homeGreeting })
        .id(space?.id)
    }

    private var homeGreeting: some View {
        TimelineView(.everyMinute) { clock in
            Text(welcomeTitle(at: clock.date))
                .font(.system(size: greetingFontSize, weight: .medium).width(.expanded))
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(maxWidth: 420)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("homeWelcomeTitle")
        }
    }

    private func completeCard(_ card: HomeCard, for provider: HomeCardProvider) -> Bool {
        let cards = session.visibleHomeCards
        guard activeDeparture == nil, let current = cards.first(where: {
            $0.id == card.id && $0.contentVersion == card.contentVersion
        }) else { return false }
        let departure = CardDeparture(owner: session.ownership, spaceID: space?.id, cardID: current.id, cards: cards)
        do {
            try withAnimation(.easeOut(duration: reduceMotion ? 0.16 : 0.23), completionCriteria: .logicallyComplete) {
                try session.setHomeCardDone(current, done: true, for: provider)
                // Keep the row in the deck until the swipe finishes animating.
                cardDeparture = departure
            } completion: {
                guard activeDeparture?.id == departure.id else { return }
                cardDeparture = nil
                workspaceToast.show("Card completed · Undo") {
                    guard session.ownership == departure.owner else { return }
                    do { try session.setHomeCardDone(current, done: false, for: provider) }
                    catch { workspaceToast.show("Could not restore the card", warning: true) }
                }
            }
            return true
        } catch {
            workspaceToast.show("Could not complete the card", warning: true)
            return false
        }
    }

    private func prepareCardDraft(_ card: HomeCard, spaceID: String) {
        guard cardComposer == nil, session.selectedSpaceID == spaceID, session.visibleHomeCards.contains(card) else { return }
        let homeDraft = session.homeDraft(for: spaceID)
        guard homeDraft.text.isEmpty, !homeDraft.hasContent, !homeDraft.isSending else { return }
        let title = card.presentation?.title ?? card.title
        let summary = card.presentation?.summary ?? card.summary
        let instruction = card.presentation?.action ?? {
            switch card.plugin ?? card.source.rawValue {
            case "linear", "jira": String(localized: "Help me plan the next steps for this issue.")
            case "gmail": String(localized: "Help me draft a reply to this email.")
            case "slack": String(localized: "Help me draft a reply to this message.")
            case "google-calendar": String(localized: "Help me prepare for this event.")
            default: String(localized: "Help me review this item and decide what to do next.")
            }
        }()
        let sourceContext = [title, summary].filter { !$0.isEmpty }.joined(separator: "\n")
        let draft = ConversationDraft()
        draft.text = [instruction, sourceContext, card.url.absoluteString].joined(separator: "\n\n")
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) { cardComposer = CardComposer(card: card, draft: draft) }
        cardComposerFocus = true
    }

    private func closeSelectedCard() {
        guard cardComposer != nil else { return }
        cardComposerFocus = false
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) { cardComposer = nil }
    }

    private func resetCardPresentation() {
        cardDeparture = nil
        closeSelectedCard()
        deckControl.close()
    }

    private func welcomeTitle(at date: Date) -> LocalizedStringKey {
        switch Calendar.autoupdatingCurrent.component(.hour, from: date) {
        case 6..<12: "The day’s a rough draft."
        case 12..<18: "Meanwhile, this afternoon…"
        case 18..<22: "Welcome to the B-side."
        default: "The night has a bonus track."
        }
    }
}

@Observable
private final class HomeDeckControl {
    var isOpen = false
    private(set) var closeRequest = 0

    func close() {
        isOpen = false
        closeRequest += 1
    }
}

private struct HomeCardsDeck<Greeting: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    private static var travel: CGFloat { 184 }
    private static var chromeOverlap: CGFloat { 112 }
    private struct Offset: Equatable {
        var bounded: CGFloat = 0
        var overscroll: CGFloat = 0
    }
    let cards: [HomeCard]
    let cardsRevealed: Bool
    let departingCardID: String?
    let control: HomeDeckControl
    let composerFocused: Bool
    let canPrepareDraft: Bool
    let markDone: ((HomeCard) -> Bool)?
    let prepareDraft: (HomeCard) -> Void
    @ViewBuilder let greeting: () -> Greeting
    @State private var position = ScrollPosition(y: 0)
    @State private var offset = Offset()
    @State private var previousCardIDs: [String] = []
    @ScaledMetric(relativeTo: .body) private var compactHeight = 76.0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var canScroll: Bool { cardsRevealed && !cards.isEmpty }
    private var progress: CGFloat { canScroll ? min(1, offset.bounded / Self.travel) : 0 }
    private var isOpen: Bool { canScroll && offset.bounded >= Self.travel - 1 }
    private var cardIDs: [String] { cards.map(\.id) }
    private var layoutAnimation: Animation? {
        guard isOpen, !reduceMotion else { return nil }
        // A feed reorder can send existing cards across each other.
        let ids = cardIDs
        guard previousCardIDs.filter(ids.contains) == ids.filter(previousCardIDs.contains) else { return nil }
        return .easeInOut(duration: 0.24)
    }
    private var cardTransition: AnyTransition {
        guard isOpen else { return .identity }
        let entrance: AnyTransition = reduceMotion ? .opacity : .offset(y: 22).combined(with: .opacity)
        return .asymmetric(insertion: entrance.animation(.easeOut(duration: reduceMotion ? 0.16 : 0.27).delay(0.06)),
                           removal: .identity)
    }

    var body: some View {
        GeometryReader { viewport in
            ScrollView {
                HomeDeckLayout(viewportHeight: viewport.size.height, travel: Self.travel, progress: progress,
                               compactHeight: compactHeight, entranceProgress: cardsRevealed ? 1 : 0) {
                    greeting()
                    ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
                        let departing = card.id == departingCardID
                        let canInteract = cardsRevealed && !departing && (isOpen || index == 0)
                        cardFace(card, index: index, departureDistance: departing ? viewport.size.width : nil)
                            .opacity(cardsRevealed && !departing ? 1 : 0)
                            .allowsHitTesting(canInteract)
                            .accessibilityHidden(!canInteract)
                            .zIndex(-Double(index))
                            .transition(cardTransition)
                    }
                }
                .animation(layoutAnimation, value: cardIDs)
                .frame(maxWidth: 520)
                .padding(.horizontal, 22)
                .frame(maxWidth: .infinity)
                .background(alignment: .center) { KeyboardDismissBackground().allowsHitTesting(composerFocused) }
                .offset(y: offset.overscroll)
            }
            .scrollPosition($position)
            .scrollTargetBehavior(HomeDeckSnap(travel: Self.travel))
            .scrollDisabled(!canScroll)
            .scrollIndicators(.hidden)
            .scrollClipDisabled()
            .scrollEdgeEffectStyle(.soft, for: .top)
            // Extend drawing behind the glass without extending the list's scroll range.
            .padding(.vertical, Self.chromeOverlap)
            .clipped()
            .padding(.vertical, -Self.chromeOverlap)
            .onScrollGeometryChange(for: Offset.self) { geometry in
                let y = geometry.contentOffset.y + geometry.contentInsets.top
                let end = max(0, geometry.contentSize.height - geometry.containerSize.height
                              + geometry.contentInsets.top + geometry.contentInsets.bottom)
                let bounded = min(end, max(0, y))
                // Counter the native rubber band at the two endpoints.
                return Offset(bounded: bounded, overscroll: y - bounded)
            } action: { _, value in
                offset = value
            }
            .accessibilityIdentifier("homeSourceCards")
        }
        .onChange(of: cardIDs, initial: true) { _, ids in previousCardIDs = ids }
        .onChange(of: isOpen) { _, open in control.isOpen = open }
        .onChange(of: control.closeRequest) { _, _ in scroll(to: 0) }
        .onDisappear { control.isOpen = false }
    }

    private func scroll(to offset: CGFloat) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.32)) { position.scrollTo(y: offset) }
    }

    private func cardFace(_ card: HomeCard, index: Int, departureDistance: CGFloat?) -> some View {
        let detail = min(1, max(0, (progress - 0.12 - CGFloat(index) * 0.09) / 0.5))
        let done = doneAction(for: card)
        return ExpandedHomeCard(card: card, prepareDraft: canPrepareDraft ? { prepareDraft(card) } : nil)
            .fixedSize(horizontal: false, vertical: true)
            .opacity(detail)
            .allowsHitTesting(isOpen)
            .accessibilityActions {
                if let done { Button("Done") { _ = done() } }
            }
            .accessibilityHidden(!isOpen)
            .frame(minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
            .background(alignment: .center) { HomeCardSurface() }
            .clipShape(.rect(cornerRadius: HomeCardSurface.radius))
            .modifier(HomeCardDoneSwipe(enabled: isOpen, departureDistance: departureDistance, done: done))
            .overlay(alignment: .topLeading) {
                if index == 0 && !isOpen {
                    Button { scroll(to: Self.travel) } label: {
                        compactPreview(card)
                            .opacity(1 - detail)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            .clipShape(.rect(cornerRadius: HomeCardSurface.radius))
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(Text("Expands your Home Cards"))
                    .accessibilityIdentifier("homeCardsExpand")
                }
            }
    }

    private func doneAction(for card: HomeCard) -> (() -> Bool)? {
        guard let markDone, card.contentVersion != nil else { return nil }
        return { markDone(card) }
    }

    private func compactPreview(_ card: HomeCard) -> some View {
        HStack(spacing: 13) {
            HomeCardArtwork(card: card, size: 46)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: card.presentation?.title ?? card.title)
                    .font(.headline)
                    .lineLimit(1)
                let summary = card.presentation?.summary ?? card.summary
                if !summary.isEmpty {
                    Text(verbatim: summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .frame(height: compactHeight)
    }
}

private struct HomeCardDoneSwipe: ViewModifier {
    let enabled: Bool
    let departureDistance: CGFloat?
    let done: (() -> Bool)?
    @State private var dragging = false
    @State private var revealed: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let revealWidth: CGFloat = 86
    private let completionDistance: CGFloat = 145

    func body(content: Content) -> some View {
        let canSwipe = done != nil && (enabled || dragging) && departureDistance == nil
        return content
            .offset(x: -(reduceMotion ? revealed : departureDistance ?? revealed))
            .background(alignment: .trailing) {
                if revealed > 0 {
                    doneIndicator(revealed: revealed)
                }
            }
            // Keep the card mounted when the deck crosses the expanded threshold.
            .contentShape(.rect)
            .gesture(HomeCardHorizontalPan(enabled: canSwipe) { phase, x in
                switch phase {
                case .began, .changed:
                    dragging = true
                    revealed = distance(for: x)
                case .ended, .cancelled, .failed:
                    if phase == .ended, distance(for: x) >= completionDistance, done?() == true {
                        dragging = false
                        return
                    }
                    withAnimation(reduceMotion ? nil : .spring(response: 0.27, dampingFraction: 0.82)) {
                        dragging = false
                        revealed = 0
                    }
                default:
                    break
                }
            })
            .onChange(of: departureDistance != nil) { _, departing in
                if !departing { revealed = 0 }
            }
    }

    private func doneIndicator(revealed: CGFloat) -> some View {
        let growth = min(1, revealed / revealWidth)
        let progress = min(1, revealed / completionDistance)
        let armed = progress >= 1
        return ZStack {
            Circle().fill(.primary.opacity(armed ? 1 : 0.06))
            Circle().strokeBorder(.primary.opacity(0.2), lineWidth: 1.5)
            Circle().inset(by: 0.75).trim(from: 0, to: progress)
                .stroke(.primary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Image(systemName: "checkmark")
                .font(.headline.weight(.semibold))
                .foregroundStyle(armed ? Color(.systemBackground) : Color.primary)
        }
        .frame(width: 44, height: 44)
        .scaleEffect(growth)
        .opacity(min(1, growth * 2))
        .frame(width: revealed)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func distance(for translation: CGFloat) -> CGFloat {
        min(174, max(0, -translation))
    }
}

private struct HomeCardHorizontalPan: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let update: (UIGestureRecognizer.State, CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> Pan {
        let pan = Pan()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        pan.isEnabled = enabled
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: Pan, context: Context) {
        if recognizer.isEnabled != enabled { recognizer.isEnabled = enabled }
    }

    func handleUIGestureRecognizerAction(_ recognizer: Pan, context: Context) {
        update(recognizer.state, recognizer.movement.x)
    }

    final class Pan: UIPanGestureRecognizer {
        private var origin: CGPoint?
        private(set) var movement = CGPoint.zero

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            if origin == nil { origin = touches.first?.location(in: view?.window) }
            super.touchesBegan(touches, with: event)
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
            trackMovement(touches)
            super.touchesMoved(touches, with: event)
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            trackMovement(touches)
            super.touchesEnded(touches, with: event)
        }

        override func reset() {
            super.reset()
            origin = nil
            movement = .zero
        }

        private func trackMovement(_ touches: Set<UITouch>) {
            // UIKit can report zero translation while deciding a fast pan's axis.
            guard let origin, let touch = touches.first else { return }
            let point = touch.location(in: view?.window)
            movement = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? Pan else { return false }
            let movement = pan.movement
            return -movement.x > abs(movement.y)
        }

        // Let the card decide the axis before the enclosing deck starts scrolling.
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard gestureRecognizer.isEnabled, let scroll = other.view as? UIScrollView, other === scroll.panGestureRecognizer,
                  let cardView = gestureRecognizer.view else { return false }
            return cardView.isDescendant(of: scroll)
        }
    }
}

private struct HomeDeckLayout: Layout {
    private static let inset: CGFloat = 12
    private static let spacing: CGFloat = 14
    private static let greetingGap: CGFloat = 20
    let viewportHeight: CGFloat
    let travel: CGFloat
    let progress: CGFloat
    let compactHeight: CGFloat
    var entranceProgress: CGFloat
    var animatableData: CGFloat {
        get { entranceProgress }
        set { entranceProgress = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width
        guard subviews.count > 1 else { return CGSize(width: width, height: viewportHeight) }
        let heights = subviews.map { $0.sizeThatFits(.init(width: width, height: nil)).height }
        let gaps = Self.greetingGap + Self.spacing * CGFloat(max(0, heights.count - 2))
        let openHeight = Self.inset * 2 + gaps + heights.reduce(0, +)
        // The content size stays fixed while the visible cards change shape.
        return CGSize(width: width, height: travel + max(viewportHeight, openHeight))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let greeting = subviews.first else { return }
        let width = bounds.width
        let greetingHeight = greeting.sizeThatFits(.init(width: width, height: nil)).height
        let stackDepth = CGFloat(max(0, subviews.count - 2)) * 7
        let welcomeTop = max(Self.inset, (viewportHeight - greetingHeight) / 2)
        let groupHeight = greetingHeight + Self.greetingGap + compactHeight + stackDepth
        let groupTop = max(Self.inset, (viewportHeight - groupHeight) / 2)
        let closedTop = subviews.count > 1 ? welcomeTop + (groupTop - welcomeTop) * entranceProgress : welcomeTop
        let openTop = travel + Self.inset
        greeting.place(at: CGPoint(x: bounds.midX, y: bounds.minY + mix(closedTop, openTop)),
                       anchor: .top, proposal: .init(width: width, height: greetingHeight))
        var openY = openTop + greetingHeight + Self.greetingGap
        for (index, card) in subviews.dropFirst().enumerated() {
            let height = card.sizeThatFits(.init(width: width, height: nil)).height
            let closedY = closedTop + greetingHeight + Self.greetingGap + CGFloat(index) * 7 + (1 - entranceProgress) * 28
            let cardWidth = max(0, mix(width - CGFloat(index) * 12, width))
            card.place(at: CGPoint(x: bounds.midX, y: bounds.minY + mix(closedY, openY)),
                       anchor: .top, proposal: .init(width: cardWidth, height: mix(compactHeight, height)))
            openY += height + Self.spacing
        }
    }

    private func mix(_ start: CGFloat, _ end: CGFloat) -> CGFloat {
        start + (end - start) * progress
    }
}

private struct HomeDeckSnap: ScrollTargetBehavior {
    let travel: CGFloat

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        let start = context.originalTarget.rect.minY
        let end = target.rect.minY
        if start < travel - 1 {
            // A flick from the stack opens it before normal list scrolling begins.
            target.rect.origin.y = end >= travel / 2 ? travel : 0
        } else if start > travel + 1 {
            target.rect.origin.y = max(travel, end)
        } else if end < travel {
            target.rect.origin.y = end < travel / 2 ? 0 : travel
        }
    }
}

private struct HomeCardSurface: View {
    static let radius: CGFloat = 24

    var body: some View {
        RoundedRectangle(cornerRadius: Self.radius)
            .fill(Color(.secondarySystemBackground))
            .overlay { RoundedRectangle(cornerRadius: Self.radius).strokeBorder(.primary.opacity(0.12)) }
    }
}

private struct HomeCardArtwork: View {
    let card: HomeCard
    let size: CGFloat

    private var bundledIcon: UIImage? {
        switch card.plugin ?? card.source.rawValue {
        case "linear": UIImage(named: "HomeCardPluginLinear")
        case "github": UIImage(named: "HomeCardPluginGitHub")
        case "slack": UIImage(named: "HomeCardPluginSlack")
        case "jira": UIImage(named: "HomeCardPluginJira")
        case "gmail": UIImage(named: "HomeCardPluginGmail")
        case "google-calendar": UIImage(named: "HomeCardPluginGoogleCalendar")
        default: nil
        }
    }

    var body: some View {
        Group {
            if let data = card.presentation?.image?.bytes, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFit()
            } else if let icon = bundledIcon ?? card.pluginIcon.flatMap({ UIImage(data: $0) }) {
                Image(uiImage: icon).resizable().scaledToFit().padding(size * 0.13)
            } else {
                Image(systemName: "puzzlepiece.extension.fill")
                    .font(.system(size: size * 0.52))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct HomeCardActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(.primary)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(alignment: .center) {
                RoundedRectangle(cornerRadius: 14)
                    .fill(.primary.opacity(configuration.isPressed ? 0.09 : 0.025))
                    .strokeBorder(.primary.opacity(0.21))
            }
            .contentShape(RoundedRectangle(cornerRadius: 14))
    }
}

private struct ExpandedHomeCard: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let card: HomeCard
    let prepareDraft: (() -> Void)?
    var showsAction = true

    private var summary: String { card.presentation?.summary ?? card.summary }
    private var action: String {
        if let action = card.presentation?.action { return action }
        return switch card.source {
        case .linear: String(localized: "Plan next steps")
        case .gmail: String(localized: "Draft a reply")
        default: String(localized: "Review next steps")
        }
    }

    private var linkedSummary: AttributedString {
        var text = AttributedString(summary)
        if let label = card.presentation?.sourceLabel, !label.isEmpty, let range = text.range(of: label) {
            text.replaceSubrange(range, with: sourceLink(label))
        } else {
            if !summary.isEmpty { text += AttributedString(" ") }
            text += sourceLink(String(localized: "Original"))
        }
        return text
    }

    private func sourceLink(_ label: String) -> AttributedString {
        var link = AttributedString(label + "\u{00a0}↗")
        link.link = card.url
        link.underlineStyle = .single
        return link
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 17) {
            HStack(alignment: .top, spacing: 8) {
                Text(verbatim: card.presentation?.title ?? card.title)
                    .font(.title3.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                HomeCardArtwork(card: card, size: 48)
            }
            if !summary.isEmpty || prepareDraft != nil {
                Text(linkedSummary)
                    .font(.body)
                    .foregroundStyle(.primary.opacity(0.85))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if showsAction {
                Group {
                    if let prepareDraft {
                        Button(action: prepareDraft) { Text(verbatim: action) }
                            .accessibilityHint(Text("Prepares an editable chat draft"))
                    } else {
                        Link("Open original", destination: card.url)
                    }
                }
                .buttonStyle(HomeCardActionStyle())
            }
        }
        .padding(19)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

private struct UnpairedHomeArea: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let pair: () -> Void
    let pairingTransition: Namespace.ID
    @State private var showsPairingHelp = false

    var body: some View {
        GeometryReader { viewport in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 24)
                    EmptyStateView(artwork: .pairing, title: "Connect your computer",
                                   description: Text("Open Mains on your computer and scan its pairing code.")) {
                        VStack(spacing: 4) {
                            Button("Scan pairing code", action: pair)
                                .buttonStyle(PairingActionStyle())
                                .matchedTransitionSource(id: HomeView.pairingButtonID, in: pairingTransition) {
                                    $0.clipShape(RoundedRectangle(cornerRadius: 12))
                                }
                                .accessibilityIdentifier("scanPairingCode")
                            Button("Where’s the code?") { showsPairingHelp = true }
                                .font(.subheadline).foregroundStyle(.secondary)
                                .padding(.horizontal, 12).frame(minHeight: 44).contentShape(.rect)
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("pairingHelp")
                        }
                    }
                    Spacer(minLength: 24)
                    Button {
                        do { try session.startDemo() } catch { session.actionError = error.localizedDescription }
                    } label: {
                        Text("Try Demo Mode")
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 16).frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain).foregroundStyle(.secondary)
                    .accessibilityIdentifier("startDemo")
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24).padding(.bottom, HomeView.composerBottomInset)
                .frame(maxWidth: .infinity, minHeight: viewport.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .alert("Find your pairing code", isPresented: $showsPairingHelp) {
            Button("OK", role: .cancel) { }
        } message: {
            Text("In Mains on your computer, open Settings → Connect. Turn on Allow remote access, then enable Network access (LAN) or Tailscale HTTPS. Under Devices, select Show pairing code.")
        }
    }
}

struct HomeComposerArea: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let space: Space
    @Binding var targetPicker: Bool
    @Binding var modelSheet: Bool
    @Binding var optionsSheet: Bool
    @Binding var consent: ConsentContext?
    let editorExpanded: Bool
    let fixedWorkspace: Workspace?
    let fixedProject: ProjectCollection?
    let onWorkspaceRequired: (() -> Void)?
    let focusChanged: ((Bool) -> Void)?
    let focusRequest: Bool?
    let isCurrent: () -> Bool
    let onCreated: (String) -> Void
    private let isCardDraft: Bool
    @Bindable private var draft: ConversationDraft
    @Environment(PromptHandoff.self) private var promptHandoff: PromptHandoff?
    private var target: HomeTarget { session.homeTargets[space.id] ?? HomeTarget() }
    private var workspaceID: String? { fixedWorkspace?.id ?? target.workspaceID }
    private var workspace: Workspace? { session.workspaces.first { $0.id == workspaceID && $0.isReplica != true } }
    private var workspaceIcon: String? { session.projects.first { $0.id == workspace?.projectId }?.icon }
    private var collection: ProjectCollection? { session.collections.first { $0.id == target.collectionID } }
    private var hasFixedTarget: Bool { fixedWorkspace != nil || fixedProject != nil }
    private var uncertain: Bool { session.pendingMessage?.status == .uncertain }
    private var ready: Bool { session.isConnected && !session.sending && !uncertain && session.pendingFork == nil && session.pendingConversationAction == nil }
    private var targetReady: Bool { space.mode != "developer" || workspace != nil && session.gitStates.first(where: { $0.workspaceId == workspace?.id })?.pathExists != false }
    init(session: BackendSession, space: Space, targetPicker: Binding<Bool>, modelSheet: Binding<Bool>, optionsSheet: Binding<Bool>,
         consent: Binding<ConsentContext?>, editorExpanded: Bool, fixedWorkspace: Workspace? = nil,
         fixedProject: ProjectCollection? = nil, cardDraft: ConversationDraft? = nil,
         onWorkspaceRequired: (() -> Void)? = nil,
         focusChanged: ((Bool) -> Void)? = nil, focusRequest: Bool? = nil, isCurrent: @escaping () -> Bool = { true },
         onCreated: @escaping (String) -> Void) {
        self.session = session; self.space = space; _targetPicker = targetPicker; _modelSheet = modelSheet; _optionsSheet = optionsSheet
        _consent = consent; self.editorExpanded = editorExpanded
        self.onWorkspaceRequired = onWorkspaceRequired
        self.fixedWorkspace = fixedWorkspace; self.fixedProject = fixedProject
        self.focusChanged = focusChanged; self.focusRequest = focusRequest; self.isCurrent = isCurrent; self.onCreated = onCreated
        isCardDraft = cardDraft != nil
        if let cardDraft {
            draft = cardDraft
        } else if let fixedProject {
            draft = session.homeDraft(for: space.id, collectionID: fixedProject.id)
        } else {
            draft = session.homeDraft(for: space.id, workspaceID: fixedWorkspace?.id)
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !editorExpanded {
                if !hasFixedTarget, session.isDemo, draft.text.isEmpty {
                    Button {
                        draft.text = "Review this workspace and suggest the next steps"
                    } label: {
                        Label("Try a sample request", systemImage: "sparkles").font(.footnote.weight(.medium))
                            .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.plain).foregroundStyle(.secondary).padding(.horizontal, 16)
                    .accessibilityIdentifier("demoSuggestedPrompt")
                    Button {
                        draft.text = DemoBackend.decisionPrompt
                    } label: {
                        Label("Try approvals and questions", systemImage: "hand.raised").font(.footnote.weight(.medium))
                            .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.plain).foregroundStyle(.secondary).padding(.horizontal, 16)
                    .accessibilityIdentifier("demoDecisionsPrompt")
                    Button { draft.text = DemoBackend.subagentsPrompt } label: {
                        Label("Try subagents", systemImage: "person.crop.rectangle.stack").font(.footnote.weight(.medium))
                            .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.plain).foregroundStyle(.secondary).padding(.horizontal, 16)
                    .accessibilityIdentifier("demoSubagentsPrompt")
                    if space.mode != "chat" {
                        Button {
                            draft.text = DemoBackend.changesPrompt
                        } label: {
                            Label("Try file changes", systemImage: "doc.badge.plus").font(.footnote.weight(.medium))
                                .frame(maxWidth: .infinity, minHeight: 32)
                        }
                        .buttonStyle(.plain).foregroundStyle(.secondary).padding(.horizontal, 16)
                        .accessibilityIdentifier("demoChangesPrompt")
                    }
                }
                if uncertain, let pending = session.pendingMessage {
                    ChatNotice(title: "Delivery unconfirmed", message: "“\(pending.text.prefix(160))”\nCheck this message before starting another conversation.", symbol: "exclamationmark.circle", warning: true) {
                        Button(session.sending ? "Checking…" : "Check delivery") {
                            Task { await checkDelivery(pending) }
                        }.disabled(!session.isConnected || session.sending).accessibilityIdentifier("checkDelivery")
                    }
                } else if let failure = draft.failure {
                    ChatNotice(title: draft.failureTitle, message: failure, symbol: "exclamationmark.circle", warning: true) {
                        if !hasFixedTarget, !targetReady {
                            Button("Choose a workspace") { targetPicker = true }.accessibilityIdentifier("chooseRequiredWorkspace")
                        }
                        if let unsent = draft.unsentText {
                            Button("Copy unsent message") { UIPasteboard.general.string = unsent }
                            if !draft.unsentAttachments.isEmpty { Button("Use failed message and files") { draft.restoreUnsent() } }
                        }
                        Button("Dismiss") { draft.dismissFailure() }
                    }
                }
                if !hasFixedTarget && !isCardDraft {
                    Button { targetPicker = true } label: {
                        HStack(spacing: 8) {
                            if space.mode == "developer" {
                                RegistryIcon(token: workspaceIcon, size: 15)
                            }
                            else { RegistryIcon(token: collection?.icon, fallback: "tray", size: 15) }
                            Text(space.mode == "developer" ? workspace?.name ?? "Workspace" : collection?.name ?? "No project")
                                .font(.footnote.weight(.semibold)).lineLimit(1)
                            Image(systemName: "chevron.down").font(.caption).foregroundStyle(.secondary)
                        }
                        .foregroundStyle(.primary).padding(.horizontal, 14).frame(minHeight: 36)
                    }
                    .buttonStyle(ChatPressStyle()).modifier(GlassSurface(radius: 20))
                    .composerPickerSource(.target)
                    .disabled(!ready).padding(.horizontal, 16).accessibilityIdentifier("chooseTarget")
                }
            }
            MessageComposer(session: session, context: ComposerContext(space: space, workspace: fixedWorkspace, project: fixedProject),
                         draft: draft, canSend: ready, collapsesWhenUnfocused: true,
                         model: { modelSheet = true }, options: { optionsSheet = true }, send: prepareSend,
                         focusChanged: focusChanged, focusRequest: focusRequest)
        }.padding(.bottom, HomeView.composerBottomInset)
        .sheet(item: $consent) { context in
            ConsentView(context: context) {
                guard context.backendID == session.pairing?.descriptor.backendId, context.providerID == space.providerId else { return }
                session.grantConsent(providerID: context.providerID, backendID: context.backendID)
                Task { await send() }
            }
        }
    }
    private func prepareSend(_ origin: CGRect?) {
        guard ready, isCurrent(), let backendID = session.pairing?.descriptor.backendId else { return }
        guard validateTarget() else { return }
        if !session.hasConsent(providerID: space.providerId) { consent = ConsentContext(backendID: backendID, providerID: space.providerId, isDemo: session.isDemo) }
        else { Task { await send(origin: origin) } }
    }
    private func send(origin: CGRect? = nil) async {
        guard ready, isCurrent(), session.selectedSpaceID == space.id, validateTarget(), let submission = draft.begin() else { return }
        let owner = session.ownership
        let settings = session.settings(for: space)
        do {
            let id = try await session.send(submission.text, spaceID: space.id, mode: space.mode, workspaceID: workspaceID,
                collectionID: fixedProject?.id ?? collection?.id, settings: settings, attachments: submission.attachments,
                contextSkills: submission.contextSkills, contextScope: submission.contextScope)
            guard owner == session.ownership else { return }
            draft.accept(submission)
            if isCurrent(), session.selectedSpaceID == space.id {
                if let origin, let pending = session.pendingMessage, pending.runID == id {
                    promptHandoff?.begin(origin: origin, pending: pending, owner: owner)
                }
                draft.transfer(to: session.draft(for: id))
                onCreated(id)
            }
        } catch {
            guard owner == session.ownership else { return }
            draft.reject(submission, message: error.localizedDescription, uncertain: uncertain)
        }
    }
    private func checkDelivery(_ pending: PendingMessage) async {
        guard isCurrent(), session.pendingMessage?.id == pending.id else { return }
        let owner = session.ownership
        do {
            if let inputID = pending.queueInputID, hasFixedTarget {
                _ = try await session.checkQueuedInput(inputID)
                return
            }
            let id = try await session.checkDelivery()
            guard owner == session.ownership else { return }
            if hasFixedTarget {
                guard session.selectedSpaceID == space.id,
                      pending.startsConversation(spaceID: space.id, workspaceID: fixedWorkspace?.id, collectionID: fixedProject?.id) else { return }
            }
            draft.dismissFailure()
            if isCurrent() { onCreated(id) }
        } catch {
            if owner == session.ownership { draft.showFailure(error.localizedDescription) }
        }
    }
    private func validateTarget() -> Bool {
        guard !targetReady else { return true }
        if fixedWorkspace != nil {
            draft.showFailure("This workspace’s folder is unavailable on your computer.", title: "Workspace unavailable")
        } else { onWorkspaceRequired?() }
        return false
    }
}

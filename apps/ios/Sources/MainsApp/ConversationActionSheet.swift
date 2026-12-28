import CoreText
import SwiftUI
import UIKit

struct ConversationActionRequest: Identifiable {
    enum Prompt { case rename, move, share, delete }
    let runID: String
    let title: String
    let owner: Int
    let prompt: Prompt
    var id: String { runID }
}

struct ConversationMenuActions: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let run: Conversation
    @Binding var request: ConversationActionRequest?

    var body: some View {
        if !run.isReadOnly {
            if session.supportsChatOrganization {
                Button("Rename", systemImage: "pencil") { present(.rename) }
                    .disabled(!session.canManageConversation(run.id, action: .rename(run.displayTitle)))
                    .accessibilityIdentifier("renameConversation")
                if run.isPinnableChat && (run.mode != "developer" || session.supportsCodePins) {
                    let pinned = run.pinnedAt != nil
                    Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
                        perform(.setPinned(!pinned))
                    }
                    .disabled(!session.canManageConversation(run.id, action: .setPinned(!pinned)))
                    .accessibilityIdentifier("pinConversation")
                }
            }
            if run.mode == "work" || run.mode == "chat" {
                Button("Move to project", systemImage: "folder") { present(.move) }
                    .disabled(!session.canManageConversation(run.id, action: .moveToProject(nil)))
                    .accessibilityIdentifier("moveConversationToProject")
            }
            if session.supportsConversationSharing {
                Button("Share conversation", systemImage: "square.and.arrow.up") { present(.share) }
                    .disabled(!session.isConnected)
                    .accessibilityIdentifier("shareConversation")
            }
            Divider()
            let canArchive = session.canManageConversation(run.id, action: .archive)
            Button { perform(.archive) } label: {
                Label { Text("Archive") } icon: {
                    menuIcon("archivebox", tint: canArchive ? nil : .tertiaryLabel)
                }
            }
            .disabled(!canArchive)
            .accessibilityIdentifier("archiveConversation")
            let canDelete = session.canManageConversation(run.id, action: .delete)
            Button(role: .destructive) { present(.delete) } label: {
                Label { Text("Delete") } icon: {
                    menuIcon("trash", tint: canDelete ? .systemRed : .tertiaryLabel)
                }
            }
            .disabled(!canDelete)
            .accessibilityIdentifier("deleteConversation")
        }
    }

    private func menuIcon(_ systemImage: String, tint: UIColor?) -> Image {
        // The native menu can leave icons at full contrast even when the item is disabled.
        if let tint, let image = UIImage(systemName: systemImage) {
            return Image(uiImage: image.withTintColor(tint, renderingMode: .alwaysOriginal)).renderingMode(.original)
        }
        return Image(systemName: systemImage)
    }

    private func present(_ prompt: ConversationActionRequest.Prompt) {
        request = .init(runID: run.id, title: run.displayTitle, owner: session.ownership, prompt: prompt)
    }

    private func perform(_ action: ConversationAction) {
        let owner = session.ownership
        Task { await performConversationAction(session, runID: run.id, owner: owner, action: action) }
    }
}

struct ConversationActionPrompts: ViewModifier {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    @Binding var request: ConversationActionRequest?

    func body(content: Content) -> some View {
        content
            .sheet(item: Binding(get: { request?.prompt == .delete ? nil : request },
                                 set: { if request?.prompt != .delete { request = $0 } })) { request in
                if request.prompt == .rename {
                    RenameItemSheet(title: "Rename chat", field: "Chat title", initialValue: request.title) { name in
                        guard request.owner == session.ownership else { throw MainsError.changedBackend }
                        try await session.manageConversation(request.runID, action: .rename(name))
                    }
                } else if request.prompt == .share {
                    ConversationShareSheet(session: session, runID: request.runID, owner: request.owner)
                } else {
                    ConversationProjectSheet(session: session, runID: request.runID, owner: request.owner)
                }
            }
            .confirmationDialog("Delete chat?", isPresented: Binding(get: { request?.prompt == .delete },
                set: { if !$0 && request?.prompt == .delete { request = nil } }), titleVisibility: .visible, presenting: request) { target in
                Button("Delete chat", role: .destructive) {
                    Task { await performConversationAction(session, runID: target.runID, owner: target.owner, action: .delete) }
                }
            } message: { _ in
                Text("This permanently deletes the chat and its chat files. This can’t be undone.")
            }
            .onChange(of: session.ownership) { _, _ in request = nil }
    }
}

private struct ConversationShareSheet: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let runID: String
    let owner: Int
    @Environment(\.dismiss) private var dismiss
    @State private var share: ConversationShare?
    @State private var busy = true
    @State private var error: String?
    @State private var confirming = false
    @State private var choosingFiles = false
    @State private var selectedFiles: [Int: String] = [:]
    @State private var selectedPosition: Int?
    @State private var contentHeight: CGFloat = 320

    private var previewPosition: Int {
        selectedPosition ?? ConversationShare.PreviewTheme.allCases.firstIndex(of: share?.linkPreview?.theme ?? .aura) ?? 0
    }

    private var theme: ConversationShare.PreviewTheme { .at(position: previewPosition) }

    var body: some View {
        let previewTitle = share?.linkPreview.map { $0.title ?? "Mains conversation" }
        let previewPanel = previewTitle.map(ConversationShareCardArtwork.titledPanel)
        let files = share?.state == .preview ? share?.availableFiles ?? [] : []
        let selectedCount = files.filter { selectedFiles[$0.id] == $0.version }.count
        return ScrollView {
            VStack(spacing: 0) {
                if let previewTitle, let previewPanel {
                    ConversationShareCardPreview(title: previewTitle, panel: previewPanel, position: previewPosition,
                                                 disabled: busy || share?.state == .pending) { step in
                        selectedPosition = previewPosition + step
                    }
                }
                HStack(alignment: .top, spacing: 8) {
                    if files.isEmpty {
                        Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
                    } else {
                        Button("Include files", systemImage: "paperclip") { choosingFiles = true }
                            .labelStyle(ConversationShareIconLabelStyle())
                            .buttonBorderShape(.circle)
                            .buttonStyle(.glass)
                            .frame(width: 44, height: 44)
                            .accessibilityValue(Text("\(selectedCount) selected"))
                            .disabled(busy || !session.isConnected)
                    }
                    VStack(spacing: 10) {
                        if let share {
                            shareActions(share, previewTitle: previewTitle, previewPanel: previewPanel)
                        }
                        if selectedCount > 0 {
                            Text("\(selectedCount) selected")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        if session.hasPendingConversationShare(runID) {
                            Button("Check link change") { Task { await change(.check) } }
                                .disabled(busy || !session.isConnected)
                        }
                        if busy { ProgressView().accessibilityLabel(share == nil ? "Loading conversation" : "Updating link") }
                        if let error {
                            Text(error).foregroundStyle(.red)
                            if share == nil && !session.hasPendingConversationShare(runID) {
                                Button("Reload") { Task { await change(.reload) } }.disabled(busy || !session.isConnected)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .multilineTextAlignment(.center)
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .labelStyle(ConversationShareIconLabelStyle())
                        .buttonBorderShape(.circle)
                        .buttonStyle(.glass)
                        .frame(width: 44, height: 44)
                }
                .padding(16)
            }
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: { height in
                if share != nil || error != nil { contentHeight = height }
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .ignoresSafeArea(.container, edges: .top)
        .presentationDetents([.height(contentHeight), .large])
        .presentationDragIndicator(.visible)
        .sheet(isPresented: $choosingFiles) { filePicker(files) }
        .confirmationDialog("Turn off link?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Turn off link", role: .destructive) { Task { await change(.revoke) } }
        } message: {
            Text("Everyone who has this link will lose access.")
        }
        .task {
            await load()
            busy = false
        }
    }

    private func filePicker(_ files: [ConversationShare.FileOption]) -> some View {
        NavigationStack {
            List(files) { file in
                Toggle(isOn: Binding(get: { selectedFiles[file.id] == file.version }, set: {
                    selectedFiles[file.id] = $0 ? file.version : nil
                })) {
                    Label {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: file.name)
                            Text(ByteCountFormatter.string(fromByteCount: Int64(file.byteSize), countStyle: .file))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    } icon: {
                        Image(systemName: "doc.text")
                    }
                }
                .disabled(busy || !session.isConnected)
            }
            .navigationTitle("Include files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { choosingFiles = false } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func shareActions(_ share: ConversationShare, previewTitle: String?, previewPanel: UIImage?) -> some View {
        let disabled = busy || !session.isConnected || session.hasPendingConversationShare(runID)
        switch share.state {
        case .preview, .pending:
            Button(share.state == .pending ? "Finish creating link" : "Create link", systemImage: "link") {
                Task { await change(.publish) }
            }
            .buttonStyle(.glassProminent)
            .buttonBorderShape(.capsule)
            .tint(Color(uiColor: .systemBlue))
            .controlSize(.large)
            .accessibilityHint("Anyone with the link can read the chat and selected files.")
            .disabled(disabled)
            .accessibilityIdentifier("createConversationShare")
            if share.state == .pending {
                Button("Turn off link", systemImage: "link.badge.minus", role: .destructive) { confirming = true }
                    .disabled(disabled)
            }
        case .active:
            if let url = share.shareURL(theme: theme) {
                Group {
                    if let previewTitle, let previewPanel {
                        let previewCard = ConversationShareCardArtwork.shareImage(theme: theme, panel: previewPanel)
                        ShareLink(item: url, preview: SharePreview(previewTitle, image: previewCard)) {
                            Label("Share link", systemImage: "square.and.arrow.up")
                        }
                    } else {
                        ShareLink(item: url, preview: SharePreview("Mains conversation")) {
                            Label("Share link", systemImage: "square.and.arrow.up")
                        }
                    }
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.capsule)
                .tint(Color(uiColor: .systemBlue))
                .controlSize(.large)
                .disabled(disabled)
                .accessibilityIdentifier("sendConversationShare")
            }
            if let expiration = share.expiration {
                Text("Expires \(expiration.formatted(date: .abbreviated, time: .omitted))")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Button("Turn off link", systemImage: "link.badge.minus", role: .destructive) { confirming = true }
                .disabled(disabled)
                .accessibilityIdentifier("revokeConversationShare")
        case .revoking:
            Button("Retry turning off link", systemImage: "link.badge.minus", role: .destructive) {
                Task { await change(.revoke) }
            }.disabled(disabled)
        }
    }

    private enum Change { case publish, revoke, check, reload }

    @MainActor private func load() async {
        do {
            let next = try await session.readConversationShare(runID, owner: owner)
            if next.state != .preview { selectedFiles.removeAll() }
            share = next
        } catch {
            guard !Task.isCancelled, session.ownership == owner else { return }
            share = nil
            if self.error == nil { self.error = error.localizedDescription }
        }
    }

    @MainActor private func change(_ action: Change) async {
        guard !busy, session.ownership == owner else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            switch action {
            case .publish:
                guard let share, let revision = share.revision else { return }
                let files = share.availableFiles?.filter { selectedFiles[$0.id] == $0.version } ?? []
                let previewTheme = share.state == .preview && share.linkPreview != nil ? theme : nil
                try await session.changeConversationShare(runID, id: share.id, revision: revision, owner: owner,
                                                          files: files, previewTheme: previewTheme)
            case .revoke:
                guard let share else { return }
                try await session.changeConversationShare(runID, id: share.id, revision: nil, owner: owner)
            case .check:
                try await session.checkConversationShare(runID, owner: owner)
            case .reload:
                break
            }
        } catch {
            guard session.ownership == owner else { return }
            self.error = error.localizedDescription
        }
        await load()
    }
}

private extension ConversationShare.PreviewTheme {
    static func at(position: Int) -> Self {
        let themes = allCases
        return themes[(position % themes.count + themes.count) % themes.count]
    }

    var label: String {
        switch self {
        case .aura: "Koruluk"
        case .midnight: "Deniz"
        case .daybreak: "Gün Batımı"
        }
    }
}

/// Gives the share sheet's round glass buttons one size, whatever the symbol's own shape.
private struct ConversationShareIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        Label(configuration).labelStyle(.iconOnly).frame(minWidth: 24, minHeight: 24)
    }
}

private struct ConversationShareCardPreview: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let title: String
    let panel: UIImage
    let position: Int
    let disabled: Bool
    let onStep: (Int) -> Void

    var body: some View {
        Image(uiImage: panel).resizable().aspectRatio(contentMode: .fit)
            .background(alignment: .center) {
                ConversationShareBackground(position: Double(position))
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.28), value: position)
                    .accessibilityHidden(true)
            }
            .accessibilityLabel(Text(verbatim: title))
            .accessibilityValue(Text(verbatim: ConversationShare.PreviewTheme.at(position: position).label))
            .overlay(alignment: .center) {
                HStack {
                    Button("Previous background", systemImage: "chevron.left") { onStep(-1) }
                    Spacer()
                    Button("Next background", systemImage: "chevron.right") { onStep(1) }
                }
                .labelStyle(ConversationShareIconLabelStyle())
                .font(.system(size: 17, weight: .semibold))
                .buttonBorderShape(.circle)
                .buttonStyle(.glass)
                .controlSize(.regular)
                .environment(\.colorScheme, .dark)
                .environment(\.layoutDirection, .leftToRight)
                .padding(.horizontal, 10)
                .disabled(disabled)
            }
            .clipShape(.rect(cornerRadius: 12))
    }
}

private struct ConversationShareBackground: View, Animatable {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    nonisolated var position: Double

    nonisolated var animatableData: Double {
        get { position }
        set { position = newValue }
    }

    var body: some View {
        GeometryReader { geometry in
            let leading = Int(position.rounded(.down))
            HStack(spacing: 0) {
                background(at: leading, size: geometry.size)
                background(at: leading + 1, size: geometry.size)
            }
            .environment(\.layoutDirection, .leftToRight)
            .offset(x: -CGFloat(position - Double(leading)) * geometry.size.width)
        }
        .clipped()
    }

    private func background(at index: Int, size: CGSize) -> some View {
        let artwork = ConversationShareCardArtwork.backgrounds[.at(position: index)]
        return Image(uiImage: artwork ?? UIImage()).resizable().frame(width: size.width, height: size.height)
    }
}

@MainActor private enum ConversationShareCardArtwork {
    private static let size = CGSize(width: 1200, height: 630)
    private static let bounds = CGRect(origin: .zero, size: size)
    private static let panel = loadLayer("card", extension: "png")
    static let backgrounds = Dictionary(uniqueKeysWithValues: ConversationShare.PreviewTheme.allCases.compactMap { theme in
        loadLayer(theme.rawValue, extension: "jpg").map { (theme, $0) }
    })

    private static let cardFont: UIFont = {
        if let url = Bundle.main.url(forResource: "Manrope-Medium", withExtension: "ttf", subdirectory: "share-previews/v2") {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
        return UIFont(name: "Manrope-Medium", size: 65)
            ?? UIFont(name: "AvenirNext-Medium", size: 65)
            ?? .systemFont(ofSize: 65, weight: .medium)
    }()

    private static func loadLayer(_ name: String, extension fileExtension: String) -> UIImage? {
        Bundle.main.url(forResource: name, withExtension: fileExtension, subdirectory: "share-previews/v2/layers")
            .flatMap { UIImage(contentsOfFile: $0.path) }
    }

    private static func renderer(opaque: Bool) -> UIGraphicsImageRenderer {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = opaque
        return UIGraphicsImageRenderer(size: size, format: format)
    }

    static func titledPanel(_ title: String) -> UIImage {
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = 74
        paragraph.maximumLineHeight = 74
        paragraph.lineBreakMode = .byTruncatingTail
        paragraph.lineBreakStrategy = .pushOut
        let label = UILabel()
        label.numberOfLines = 3
        label.attributedText = NSAttributedString(string: title.split(whereSeparator: \.isWhitespace).joined(separator: " "), attributes: [
            .font: Self.cardFont, .kern: 0.26, .paragraphStyle: paragraph,
            .foregroundColor: UIColor(red: 32 / 255, green: 37 / 255, blue: 34 / 255, alpha: 1),
        ])
        let titleSize = label.sizeThatFits(CGSize(width: 714, height: 222))
        label.bounds = CGRect(x: 0, y: 0, width: 714, height: min(222, titleSize.height))
        return renderer(opaque: false).image { context in
            panel?.draw(in: bounds)
            context.cgContext.translateBy(x: 241, y: 137)
            label.drawText(in: label.bounds)
        }
    }

    static func shareImage(theme: ConversationShare.PreviewTheme, panel: UIImage) -> Image {
        guard let artwork = backgrounds[theme] else { return Image("MainsMark") }
        let image = renderer(opaque: true).image { _ in
            artwork.draw(in: bounds)
            panel.draw(in: bounds)
        }
        return Image(uiImage: image)
    }
}

@MainActor private func performConversationAction(_ session: BackendSession, runID: String, owner: Int, action: ConversationAction) async {
    guard owner == session.ownership else { return }
    do { try await session.manageConversation(runID, action: action) }
    catch {
        guard owner == session.ownership, session.pendingConversationAction?.status != .uncertain else { return }
        let message = error.localizedDescription
        session.actionError = message.contains("not available to paired devices")
            ? "Update Mains on your computer to manage chats from this iPhone." : message
    }
}

struct RenameItemSheet: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let title: String
    let field: String
    let save: (String) async throws -> Void
    @State private var value: String
    @State private var saving = false
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss

    init(title: String, field: String, initialValue: String, save: @escaping (String) async throws -> Void) {
        self.title = title
        self.field = field
        self.save = save
        _value = State(initialValue: initialValue)
    }

    private var name: String { value.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSave: Bool { !saving && !name.isEmpty && name.utf16.count <= 240 }

    var body: some View {
        NavigationStack {
            Form {
                TextField(field, text: $value).autocorrectionDisabled()
                    .submitLabel(.done).onSubmit(submit)
                    .accessibilityIdentifier("renameItemField")
                if saving { ProgressView().accessibilityLabel("Saving") }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: submit).disabled(!canSave).accessibilityIdentifier("saveItemName")
                }
            }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled(saving)
    }

    private func submit() {
        guard canSave else { return }
        let submitted = name
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do { try await save(submitted); dismiss() }
            catch { self.error = error.localizedDescription }
        }
    }
}

struct ConversationProjectSheet: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    let runID: String
    let owner: Int
    @State private var error: String?
    @State private var active = true
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        MoveToProjectSheet(projects: session.collections,
                           selectedProjectID: session.conversations.first { $0.id == runID }?.collectionId,
                           canMove: canMove, error: error,
                           rowIdentifier: { $0.map { "moveChatProject-" + $0 } ?? "moveChatNoProject" },
                           move: move) {
            if session.pendingConversationAction?.runID == runID { ConversationActionDeliveryNotice(session: session) }
        }
        .task { if owner == session.ownership { await session.refresh() } }
        .onChange(of: session.ownership) { _, _ in dismiss() }
        .onDisappear { active = false }
        .accessibilityIdentifier("moveChatProjectSheet")
    }
    private var canMove: Bool { owner == session.ownership && session.canManageConversation(runID, action: .moveToProject(nil)) }
    private func move(_ projectID: String?) {
        guard canMove else { return }
        error = nil
        Task {
            guard active && owner == session.ownership else { return }
            do {
                try await session.manageConversation(runID, action: .moveToProject(projectID))
                if active && owner == session.ownership { dismiss() }
            } catch {
                if active && owner == session.ownership && session.pendingConversationAction == nil {
                    let message = error.localizedDescription
                    self.error = message.contains("not available to paired devices")
                        ? "Update Mains on your computer to move chats from this iPhone." : message
                }
            }
        }
    }
}

struct MoveToProjectSheet<Status: View>: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let projects: [ProjectCollection]
    let selectedProjectID: String?
    var isSelectionKnown = true
    let canMove: Bool
    let error: String?
    let rowIdentifier: (String?) -> String
    let move: (String?) -> Void
    @ViewBuilder let status: () -> Status
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var visibleProjects: [ProjectCollection] {
        projects.filter { !$0.isArchived && (query.isEmpty || $0.name.localizedCaseInsensitiveContains(query)) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error { Text(error).foregroundStyle(.red).font(.subheadline) }
                destination(nil, spacing: nil) {
                    Label("No project", systemImage: "tray")
                }
                Section {
                    ForEach(visibleProjects) { project in
                        destination(project.id, spacing: 10) {
                            RegistryIcon(token: project.icon, fallback: "folder", size: 20)
                            Text(project.name).foregroundStyle(.primary)
                        }
                    }
                    if visibleProjects.isEmpty {
                        Text(query.isEmpty ? "No projects yet." : "No matching projects.").foregroundStyle(.secondary)
                    }
                } header: {
                    Text("Projects").fontWidth(.expanded)
                }
            }
            .navigationHeaderFade(background: Color(.systemGroupedBackground))
            .expandedNavigationTitle("Move to project")
            .searchable(text: $query, prompt: "Search projects")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .safeAreaInset(edge: .bottom, content: status)
        }
    }

    private func destination<Label: View>(_ id: String?, spacing: CGFloat?,
                                          @ViewBuilder label: () -> Label) -> some View {
        let selected = isSelectionKnown && selectedProjectID == id
        return Button { move(id) } label: {
            HStack(spacing: spacing) {
                label()
                Spacer()
                if selected { Image(systemName: "checkmark").foregroundStyle(.secondary).accessibilityHidden(true) }
            }.contentShape(.rect)
        }
        .disabled(!canMove || selected)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(rowIdentifier(id))
    }
}

/// Reachable even after the user dismisses the menu/sheet or changes chats.
struct ConversationActionDeliveryNotice: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    var body: some View {
        if let pending = session.pendingConversationAction, pending.status == .uncertain {
            ChatNotice(title: "Chat change unconfirmed", message: "Check whether your computer completed “\(pending.action.title)” before making another change.",
                       symbol: "exclamationmark.circle", warning: true, horizontalInset: 12) {
                Button("Check change") {
                    let owner = session.ownership
                    Task {
                        guard owner == session.ownership, session.pendingConversationAction?.id == pending.id else { return }
                        do { try await session.checkConversationAction() }
                        catch { if owner == session.ownership { session.actionError = error.localizedDescription } }
                    }
                }.disabled(!session.isConnected).accessibilityIdentifier("checkConversationAction")
            }.padding(.vertical, 8).background(Color(.systemBackground))
        }
    }
}

struct WorkspaceActionDeliveryNotice: View {
    #if DEBUG && targetEnvironment(simulator)
    @ObserveHotReload private var hotReload
    #endif
    let session: BackendSession
    var body: some View {
        if let pending = session.pendingWorkspaceAction, pending.status == .uncertain {
            ChatNotice(title: "Workspace change unconfirmed", message: "Check whether your computer completed the change.",
                       symbol: "exclamationmark.circle", warning: true, horizontalInset: 12) {
                Button("Check change") {
                    let owner = session.ownership
                    Task {
                        guard owner == session.ownership, session.pendingWorkspaceAction?.id == pending.id else { return }
                        do { try await session.checkWorkspaceAction() }
                        catch { if owner == session.ownership { session.actionError = error.localizedDescription } }
                    }
                }.disabled(!session.isConnected).accessibilityIdentifier("checkWorkspaceAction")
            }.padding(.vertical, 8).background(Color(.systemBackground))
        }
    }
}

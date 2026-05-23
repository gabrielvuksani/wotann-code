import SwiftUI

// MARK: - ChatView

/// Phase C chat shell. Delegates send / enhance / regenerate to
/// `ChatViewModel`; owns only local presentation state.
///
/// Layout:
/// * Borderless message list over OLED black. Messages flow edge-to-edge;
///   user messages sit in blue 20pt bubbles, assistant replies render as
///   plain text with no bubble.
/// * Pull-to-refresh at the top syncs fresh state from the desktop via
///   `appState.syncFromDesktop(using:)`.
/// * The new `Composer` docks at the bottom using the safe-area inset so
///   it floats above the home indicator with proper spacing.
/// * Full-screen voice mode is reached via long-press on the mic.
struct ChatView: View {
    @EnvironmentObject var appState: AppState
    @EnvironmentObject var connectionManager: ConnectionManager
    @StateObject private var viewModel: ChatViewModel
    private let conversationId: UUID

    init(
        conversationId: UUID,
        appState: AppState,
        connectionManager: ConnectionManager,
        onDeviceModelService: OnDeviceModelService
    ) {
        self.conversationId = conversationId
        _viewModel = StateObject(wrappedValue: ChatViewModel(
            conversationId: conversationId,
            appState: appState,
            connectionManager: connectionManager,
            onDeviceModelService: onDeviceModelService
        ))
    }

    var body: some View {
        ChatViewContent(viewModel: viewModel)
            // Round 9 — consume `appState.pendingDispatch` populated by
            // PromptLibraryView (Snippet Library), Siri intent results,
            // share-sheet deep links, etc. The receiver checks the
            // conversationId match (the same chat instance can be
            // re-shown for many conversations across navigation), pipes
            // the rendered text into `viewModel.inputText`, triggers
            // sendMessage via the existing dispatch path so streaming /
            // donation / RPC plumbing all match a hand-typed prompt,
            // and clears the slot exactly once.
            //
            // Two observers needed: `onAppear` covers the case where
            // the dispatch was set BEFORE the chat tab gained focus
            // (the sender path). `onChange` covers the case where the
            // chat tab is already visible and the user fires a
            // dispatch from a sheet that overlays it (e.g. Siri voice
            // result while ChatView is mid-render).
            .onAppear { consumePendingDispatchIfMatching() }
            .onChange(of: appState.pendingDispatch) { _, _ in
                consumePendingDispatchIfMatching()
            }
    }

    private func consumePendingDispatchIfMatching() {
        guard let pending = appState.pendingDispatch,
              pending.conversationId == conversationId else { return }
        // Clear FIRST so a second observer firing on the same payload
        // doesn't double-dispatch. The local `text` capture preserves
        // the value for the closure below.
        let text = pending.text
        appState.pendingDispatch = nil
        viewModel.inputText = text
        // SwiftUI commits the inputText publish on the current run loop
        // turn; defer the send to the next tick so the composer is
        // populated when sendMessage reads it.
        DispatchQueue.main.async {
            viewModel.sendMessage()
        }
    }
}

// MARK: - ChatViewContent

struct ChatViewContent: View {
    @StateObject var viewModel: ChatViewModel
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var connectionManager: ConnectionManager

    @State private var showVoiceInline = false
    @State private var showMeetMode = false
    @State private var showPlayground = false
    @State private var showRemoteDesktop = false
    @State private var showCameraInput = false
    @State private var showGitPanel = false
    @State private var showModelPicker = false
    @State private var autopilotOn = false
    @State private var quotedReply: String?
    /// Path of the file to open in the WOTANN editor sheet. nil = sheet hidden.
    /// Bound to `Composer.onMentionFile` so a `@file:<path>` mention pushes
    /// EditorView fullscreen with the file pre-loaded.
    @State private var editorFilePath: String?
    /// Cross-surface parity: research / stuck panic-button sheets.
    /// Initial topic for research is parsed from `/research <topic>`
    /// when the user types it directly into the composer.
    @State private var showResearchSheet = false
    @State private var researchInitialTopic: String = ""
    @State private var showStuckSheet = false
    @State private var stuckInitialContext: String = ""

    var body: some View {
        ZStack(alignment: .bottom) {
            WTheme.Colors.background.ignoresSafeArea()

            VStack(spacing: 0) {
                connectionStatusBar
                if let error = viewModel.errorMessage {
                    ErrorBanner(
                        message: error,
                        type: .error,
                        onRetry: { viewModel.errorMessage = nil }
                    )
                    .transition(.move(edge: .top).combined(with: .opacity))
                }
                messageList
            }

            composerDock
        }
        .background(WTheme.Colors.background)
        .navigationTitle(viewModel.conversation?.title ?? "Chat")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { chatToolbar }
        .fullScreenCover(isPresented: $showVoiceInline) {
            VoiceInlineSheet(rpcClient: connectionManager.rpcClient) { text in
                viewModel.inputText = text
                viewModel.sendMessage()
            }
        }
        .sheet(isPresented: $viewModel.showEnhanceSheet) {
            EnhancedPromptSheet(
                original: viewModel.inputText,
                enhanced: viewModel.enhancedText,
                improvements: viewModel.enhanceImprovements,
                onAccept: { viewModel.acceptEnhancement() },
                onCancel: { viewModel.showEnhanceSheet = false }
            )
        }
        .sheet(isPresented: $showMeetMode) { MeetModeView() }
        .sheet(isPresented: $showPlayground) {
            NavigationStack {
                CodePlaygroundView()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Done") { showPlayground = false }
                        }
                    }
            }
        }
        .fullScreenCover(isPresented: $showRemoteDesktop) { RemoteDesktopView() }
        .sheet(isPresented: $showGitPanel) { GitPanelView() }
        .sheet(isPresented: $showModelPicker) {
            ChatModelPickerSheet(
                providers: appState.availableProviders,
                currentProvider: displayProvider,
                currentModel: displayModel,
                onRefresh: {
                    await appState.syncFromDesktop(using: connectionManager.rpcClient)
                },
                onSelect: { selection in
                    await switchChatModel(selection)
                }
            )
        }
        .sheet(isPresented: $showCameraInput) {
            CameraInputSheet(connectionManager: connectionManager)
        }
        .fullScreenCover(item: Binding(
            get: { editorFilePath.map(EditorPath.init) },
            set: { editorFilePath = $0?.path }
        )) { wrapper in
            EditorView(
                connectionManager: connectionManager,
                initialSource: .remote(path: wrapper.path),
                onSendToChat: { prompt in
                    // The editor's "Ask WOTANN" / inline AI menu funnels
                    // its prompt back into the composer here. We append a
                    // newline-separated chunk so the user can review and
                    // edit before sending.
                    if viewModel.inputText.isEmpty {
                        viewModel.inputText = prompt
                    } else {
                        viewModel.inputText += "\n\n" + prompt
                    }
                    editorFilePath = nil
                }
            )
        }
        // Cross-surface parity: research slash-command and panic
        // button sheets. Both feed assistant content back into the
        // composer when the user opts to "Insert".
        .sheet(isPresented: $showResearchSheet) {
            ResearchSheet(
                initialTopic: researchInitialTopic,
                onInsert: { text in
                    if viewModel.inputText.isEmpty {
                        viewModel.inputText = text
                    } else {
                        viewModel.inputText += "\n\n" + text
                    }
                    researchInitialTopic = ""
                }
            )
            .environmentObject(connectionManager)
        }
        .sheet(isPresented: $showStuckSheet) {
            StuckSheet(
                initialContext: stuckInitialContext,
                onApplySuggestion: { suggestion in
                    if viewModel.inputText.isEmpty {
                        viewModel.inputText = suggestion
                    } else {
                        viewModel.inputText += "\n\n" + suggestion
                    }
                    stuckInitialContext = ""
                }
            )
            .environmentObject(connectionManager)
        }
        // Round 63 turn-25 (Lane C) — alert any user-visible attachment
        // error surfaced by the composer (camera permission denial,
        // video keyframe extraction failure, max-images cap, etc.).
        // QB#10 fail loud: failures never disappear silently.
        .alert(
            "Attachment Issue",
            isPresented: Binding(
                get: { viewModel.attachmentError != nil },
                set: { if !$0 { viewModel.attachmentError = nil } }
            ),
            presenting: viewModel.attachmentError
        ) { _ in
            Button("OK", role: .cancel) { viewModel.attachmentError = nil }
        } message: { msg in
            Text(msg)
        }
    }

    // MARK: - Cross-surface parity helpers

    /// Detects `/research <topic>` slash-command. Returns the topic
    /// (possibly empty) when the input begins with `/research `.
    private func parseResearchSlash(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/research") else { return nil }
        let suffix = trimmed.dropFirst("/research".count)
        return String(suffix).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Build the rolling context the Stuck panic button passes to
    /// `route.classify`. Uses the last user message (preferred) or
    /// the current composer text as the prompt.
    private func recentStuckContext() -> String {
        if let lastUser = viewModel.messages.reversed().first(where: { $0.role == .user }) {
            return lastUser.content
        }
        let typed = viewModel.inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed
    }

    // MARK: - Connection Status

    @ViewBuilder
    private var connectionStatusBar: some View {
        if !connectionManager.isConnected {
            ErrorBanner(
                message: "Not connected to desktop",
                type: .disconnected,
                onRetry: {
                    if let device = connectionManager.pairedDevice {
                        connectionManager.connect(host: device.host, port: device.port)
                    }
                }
            )
        } else if connectionManager.connectionMode == .remote {
            statusChip(
                icon: "antenna.radiowaves.left.and.right",
                text: "Connected via Remote Bridge",
                color: WTheme.Colors.warning
            )
        } else if connectionManager.connectionMode == .queued {
            statusChip(
                icon: "tray.full",
                text: "Messages queued for delivery",
                color: WTheme.Colors.textTertiary
            )
        }
    }

    private func statusChip(icon: String, text: String, color: Color) -> some View {
        HStack(spacing: WTheme.Spacing.xs) {
            Image(systemName: icon)
                .font(.caption2)
            Text(text)
                .font(WTheme.Typography.caption2)
        }
        .foregroundColor(color)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, WTheme.Spacing.md)
        .padding(.vertical, WTheme.Spacing.xs)
        .background(color.opacity(0.08))
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder
    private var chatToolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(viewModel.conversation?.title ?? "Chat")
                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    .foregroundColor(WTheme.Colors.textPrimary)
                if let conv = viewModel.conversation {
                    ProviderBadge(provider: conv.provider, size: .small)
                }
            }
        }
        ToolbarItem(placement: .secondaryAction) {
            Button {
                showMeetMode = true
            } label: {
                Image(systemName: "person.wave.2.fill")
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            .accessibilityLabel("Meet Mode")
        }
        // Cross-surface parity: panic button to call route.classify
        // on the recent context. Sits next to Meet so it's reachable
        // without opening the overflow menu — when stuck, every
        // extra tap matters.
        ToolbarItem(placement: .secondaryAction) {
            Button {
                stuckInitialContext = recentStuckContext()
                showStuckSheet = true
            } label: {
                Image(systemName: "questionmark.circle.fill")
                    .foregroundColor(WTheme.Colors.warning)
            }
            .accessibilityLabel("Stuck")
            .accessibilityHint("Classify your task and get an unblock suggestion")
        }
        ToolbarItem(placement: .primaryAction) {
            Menu {
                if let conv = viewModel.conversation {
                    Button {
                        viewModel.toggleStar()
                    } label: {
                        Label(
                            conv.isStarred ? "Unstar" : "Star",
                            systemImage: conv.isStarred ? "star.slash" : "star.fill"
                        )
                    }
                }
                Divider()
                Button { showCameraInput = true } label: {
                    Label("Camera Input", systemImage: "camera.fill")
                }
                Button { showPlayground = true } label: {
                    Label("Playground", systemImage: "chevron.left.forwardslash.chevron.right")
                }
                Button { showRemoteDesktop = true } label: {
                    Label("Remote Desktop", systemImage: "desktopcomputer")
                }
                Button { showGitPanel = true } label: {
                    Label("Git", systemImage: "arrow.triangle.branch")
                }
                Divider()
                Button(role: .destructive) {
                    viewModel.clearChat()
                } label: {
                    Label("Clear Chat", systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            .accessibilityLabel("Chat options")
        }
    }

    // MARK: - Message List

    private var messageList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 14) {
                    if let conv = viewModel.conversation {
                        if conv.messages.isEmpty {
                            chatEmptyState
                                .padding(.top, WTheme.Spacing.xl)
                        } else {
                            ForEach(conv.messages) { message in
                                MessageRow(
                                    message: message,
                                    onRegenerate: message.role == .assistant ? {
                                        viewModel.regenerateMessage(id: message.id)
                                    } : nil,
                                    onDelete: {
                                        viewModel.deleteMessage(id: message.id)
                                    },
                                    onReply: { quotedMessage in
                                        insertQuote(for: quotedMessage)
                                    },
                                    onRerunCompare: nil,
                                    onFork: nil,
                                    onReact: { _ in }
                                )
                                .id(message.id)
                                .transition(.asymmetric(
                                    insertion: .move(edge: .bottom).combined(with: .opacity),
                                    removal: .opacity
                                ))
                            }
                        }
                    }
                    // Reserve space so the bottom message clears the docked composer.
                    Color.clear.frame(height: composerReservedHeight)
                }
                .padding(.horizontal, 12)
                .padding(.top, WTheme.Spacing.sm)
            }
            .refreshable {
                await refreshFromDesktop()
            }
            .scrollContentBackground(.hidden)
            .onChange(of: viewModel.messages.count) { _, _ in
                if let lastId = viewModel.messages.last?.id {
                    withAnimation(WTheme.Animation.smooth) {
                        proxy.scrollTo(lastId, anchor: .bottom)
                    }
                }
            }
        }
    }

    /// Reserve enough bottom padding so the newest message is not occluded
    /// by the docked composer. 160pt covers the expanded composer + chips.
    private var composerReservedHeight: CGFloat { 200 }

    private var chatEmptyState: some View {
        VStack(spacing: WTheme.Spacing.lg) {
            Spacer(minLength: 40)
            WLogo(size: 44, glowRadius: 20)
            Text("What can I help with?")
                .font(.wotannScaled(size: 22, weight: .bold, design: .rounded))
                .tracking(-0.4)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text("Type a message or tap the mic to begin")
                .font(.wotannScaled(size: 13))
                .foregroundColor(WTheme.Colors.textSecondary)

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                quickActionCard(title: "Build", subtitle: "Write code", icon: "hammer.fill", color: WTheme.Colors.primary) {
                    viewModel.inputText = QuickActionPrompts.build
                    viewModel.sendMessage()
                }
                quickActionCard(title: "Debug", subtitle: "Fix a bug", icon: "ant.fill", color: WTheme.Colors.error) {
                    viewModel.inputText = QuickActionPrompts.debug
                    viewModel.sendMessage()
                }
                quickActionCard(title: "Review", subtitle: "Check code", icon: "doc.text.magnifyingglass", color: WTheme.Colors.success) {
                    viewModel.inputText = QuickActionPrompts.review
                    viewModel.sendMessage()
                }
                quickActionCard(title: "Explain", subtitle: "Understand code", icon: "lightbulb.fill", color: WTheme.Colors.warning) {
                    viewModel.inputText = QuickActionPrompts.explain
                    viewModel.sendMessage()
                }
            }
            .padding(.horizontal, WTheme.Spacing.md)
        }
        .frame(maxWidth: .infinity)
    }

    private func quickActionCard(
        title: String,
        subtitle: String,
        icon: String,
        color: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: {
            Haptics.shared.buttonTap()
            action()
        }) {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: icon)
                    .font(.wotannScaled(size: 16, weight: .semibold))
                    .foregroundColor(color)
                Text(title)
                    .font(.wotannScaled(size: 14, weight: .semibold, design: .rounded))
                    .foregroundColor(WTheme.Colors.textPrimary)
                Text(subtitle)
                    .font(.wotannScaled(size: 11))
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(WTheme.Colors.surface)
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: - Composer Dock

    private var composerDock: some View {
        Composer(
            text: $viewModel.inputText,
            isStreaming: viewModel.isStreaming,
            isEnhancing: viewModel.isEnhancing,
            currentModel: displayModel,
            currentProvider: displayProvider,
            estimatedCost: estimatedCost,
            autopilotOn: autopilotOn,
            onSend: {
                // Cross-surface parity: intercept `/research <topic>`
                // before falling through to the regular send path so
                // the slash-command opens the dedicated sheet rather
                // than dispatching the literal text to the assistant.
                if let topic = parseResearchSlash(viewModel.inputText) {
                    researchInitialTopic = topic
                    viewModel.inputText = ""
                    showResearchSheet = true
                    return
                }
                viewModel.sendMessage()
            },
            onEnhance: { viewModel.enhancePrompt() },
            onCancel: { viewModel.cancelStreaming() },
            onVoicePressHold: { showVoiceInline = true },
            onPlus: { showCameraInput = true },
            onToggleAutopilot: {
                autopilotOn.toggle()
                Haptics.shared.toggleOn()
            },
            onModelPicker: {
                showModelPicker = true
            },
            // Tapping the `/` chip pops the research sheet pre-filled
            // with whatever the user already typed (minus the leading
            // `/research ` prefix, if any).
            onSlashCommand: {
                researchInitialTopic = parseResearchSlash(viewModel.inputText)
                    ?? viewModel.inputText.trimmingCharacters(in: .whitespacesAndNewlines)
                showResearchSheet = true
            },
            onMention: nil,
            onSkill: nil,
            onMentionFile: { path in
                // Pop the editor full-screen with the resolved file. Composer
                // already substituted `@file:<path>` into the input text.
                editorFilePath = path
            },
            quotedReply: quotedReply,
            onClearQuote: { quotedReply = nil },
            // Round 63 turn-25 (Lane C) — multi-image / camera / video
            // multimodal pipe. PhotosPicker (multi), CameraSheet, and
            // KeyframeExtractor all funnel JPEG/PNG bytes into
            // `viewModel.attachedImagesData`. The send path forwards the
            // whole array via `chat.send(images:)`; the daemon converts
            // each entry to VisionInput via fromBuffer and threads them
            // to runtime.query({media}) per H3 audit closure.
            onImagesAttached: { fresh in
                viewModel.attachedImagesData.append(contentsOf: fresh)
            },
            onAttachmentError: { msg in
                viewModel.attachmentError = msg
            },
            attachedImagesData: viewModel.attachedImagesData,
            onClearAttachedImage: { idx in
                guard idx >= 0, idx < viewModel.attachedImagesData.count else { return }
                viewModel.attachedImagesData.remove(at: idx)
            },
            maxAttachedImages: 4
        )
        .background(
            WTheme.Colors.surface
                .shadow(color: .black.opacity(0.4), radius: 16, x: 0, y: -4)
        )
    }

    private var displayModel: String {
        viewModel.conversation?.model ?? appState.currentModel
    }

    private var displayProvider: String {
        viewModel.conversation?.provider ?? appState.currentProvider
    }

    /// Rough per-request cost estimate based on current input length.
    /// Serves as a preview only — authoritative numbers come from the
    /// desktop response.
    private var estimatedCost: Double {
        let tokens = max(1, viewModel.inputText.count / 4)
        return Double(tokens) * 0.000015
    }

    // MARK: - Helpers

    private func insertQuote(for message: Message) {
        let snippet = message.content.prefix(200)
        quotedReply = String(snippet)
    }

    private func refreshFromDesktop() async {
        Haptics.shared.pullToRefresh()
        await appState.syncFromDesktop(using: connectionManager.rpcClient)
    }

    private func switchChatModel(_ selection: ChatModelSelection) async {
        do {
            try await connectionManager.rpcClient.switchProvider(selection.provider.id, model: selection.model.id)
            await MainActor.run {
                appState.currentProvider = selection.provider.id
                appState.currentModel = selection.model.id
                appState.updateConversation(viewModel.conversationId) { conv in
                    conv.provider = selection.provider.id
                    conv.model = selection.model.id
                    conv.updatedAt = .now
                }
                Haptics.shared.success()
            }
        } catch {
            await MainActor.run {
                viewModel.errorMessage = "Model switch failed: \(error.localizedDescription)"
                HapticService.shared.trigger(.error)
            }
        }
    }
}

// MARK: - EditorPath
//
// Identifiable wrapper around a file path so SwiftUI's `.fullScreenCover(item:)`
// can drive the EditorView. Plain `String` doesn't conform to Identifiable
// because two equal paths must collapse to a single sheet.

private struct EditorPath: Identifiable, Hashable {
    let path: String
    var id: String { path }

    /// Unlabelled initializer so `.map(EditorPath.init)` is concise.
    init(_ path: String) {
        self.path = path
    }
}

private struct ChatModelSelection: Identifiable, Hashable {
    let provider: ProviderInfo
    let model: ProviderModelInfo

    var id: String { "\(provider.id)/\(model.id)" }
}

private struct ChatModelPickerSheet: View {
    let providers: [ProviderInfo]
    let currentProvider: String
    let currentModel: String
    let onRefresh: () async -> Void
    let onSelect: (ChatModelSelection) async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var isRefreshing = false
    @State private var isApplying = false
    @State private var errorMessage: String?

    private var entries: [ChatModelSelection] {
        providers
            .filter(\.isConfigured)
            .flatMap { provider in
                let details = provider.modelDetails.isEmpty
                    ? provider.models.map {
                        ProviderModelInfo(
                            id: $0,
                            name: $0,
                            supportsVision: nil,
                            supportsTools: nil,
                            supportsThinking: nil
                        )
                    }
                    : provider.modelDetails
                return details.map { ChatModelSelection(provider: provider, model: $0) }
            }
            .filter { selection in
                let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { return true }
                let q = trimmed.lowercased()
                return selection.provider.name.lowercased().contains(q)
                    || selection.provider.id.lowercased().contains(q)
                    || selection.model.id.lowercased().contains(q)
                    || selection.model.name.lowercased().contains(q)
            }
    }

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()
                VStack(spacing: 0) {
                    if let errorMessage {
                        ErrorBanner(message: errorMessage, type: .error) {
                            self.errorMessage = nil
                        }
                        .padding(.horizontal, WTheme.Spacing.md)
                        .padding(.top, WTheme.Spacing.sm)
                    }

                    if entries.isEmpty {
                        emptyState
                    } else {
                        List(entries) { selection in
                            Button {
                                apply(selection)
                            } label: {
                                row(selection)
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(WTheme.Colors.surface)
                        }
                        .scrollContentBackground(.hidden)
                    }
                }
            }
            .searchable(text: $query, prompt: "Search providers and models")
            .navigationTitle("Switch Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        refresh()
                    } label: {
                        if isRefreshing {
                            ProgressView()
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .disabled(isRefreshing || isApplying)
                }
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: WTheme.Spacing.md) {
            Image(systemName: "cpu")
                .font(.wotannScaled(size: 36, weight: .semibold))
                .foregroundColor(WTheme.Colors.primary)
            Text("No configured models")
                .font(WTheme.Typography.headline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text("Configure a provider in Settings, then refresh this list.")
                .font(WTheme.Typography.body)
                .foregroundColor(WTheme.Colors.textSecondary)
                .multilineTextAlignment(.center)
        }
        .padding(WTheme.Spacing.xl)
    }

    private func row(_ selection: ChatModelSelection) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(WTheme.Colors.provider(selection.provider.id))
                    .frame(width: 8, height: 8)
                Text(selection.provider.name)
                    .font(.wotannScaled(size: 12, weight: .bold, design: .rounded))
                    .foregroundColor(WTheme.Colors.primary)
                Spacer()
                if selection.provider.id == currentProvider && selection.model.id == currentModel {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundColor(WTheme.Colors.success)
                }
            }
            Text(selection.model.name)
                .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                .foregroundColor(WTheme.Colors.textPrimary)
            Text(selection.model.id)
                .font(.wotannScaled(size: 11, design: .monospaced))
                .foregroundColor(WTheme.Colors.textTertiary)
                .lineLimit(1)
            capabilityBadges(selection.model)
        }
        .padding(.vertical, 6)
        .opacity(isApplying ? 0.6 : 1)
    }

    private func capabilityBadges(_ model: ProviderModelInfo) -> some View {
        HStack(spacing: 6) {
            capabilityBadge("Vision", enabled: model.supportsVision)
            capabilityBadge("Tools", enabled: model.supportsTools)
            capabilityBadge("Thinking", enabled: model.supportsThinking)
        }
    }

    private func capabilityBadge(_ label: String, enabled: Bool?) -> some View {
        Text(enabled == nil ? "\(label) ?" : label)
            .font(.wotannScaled(size: 10, weight: .bold, design: .rounded))
            .foregroundColor(enabled == false ? WTheme.Colors.textTertiary : WTheme.Colors.textPrimary)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(
                Capsule(style: .continuous)
                    .fill((enabled == true ? WTheme.Colors.primary : WTheme.Colors.surfaceAlt).opacity(0.25))
            )
    }

    private func refresh() {
        isRefreshing = true
        errorMessage = nil
        Task {
            await onRefresh()
            await MainActor.run {
                isRefreshing = false
            }
        }
    }

    private func apply(_ selection: ChatModelSelection) {
        guard !isApplying else { return }
        isApplying = true
        errorMessage = nil
        Task {
            await onSelect(selection)
            await MainActor.run {
                isApplying = false
                dismiss()
            }
        }
    }
}

// MARK: - CameraInputSheet

/// Presents the ContinuityCameraService for capturing a photo as chat context.
struct CameraInputSheet: View {
    @EnvironmentObject var cameraService: ContinuityCameraService
    let connectionManager: ConnectionManager
    @Environment(\.dismiss) private var dismiss
    @State private var isCaptureInProgress = false

    var body: some View {
        NavigationStack {
            VStack(spacing: WTheme.Spacing.lg) {
                if cameraService.isStreaming {
                    VStack(spacing: WTheme.Spacing.md) {
                        Image(systemName: "camera.viewfinder")
                            .font(.wotannScaled(size: 48))
                            .foregroundColor(WTheme.Colors.primary)

                        Text("Camera Active")
                            .font(WTheme.Typography.headline)
                            .foregroundColor(WTheme.Colors.textPrimary)

                        if let deviceName = cameraService.activeDeviceName {
                            Text(deviceName)
                                .font(WTheme.Typography.caption)
                                .foregroundColor(WTheme.Colors.textSecondary)
                        }

                        Button {
                            capturePhoto()
                        } label: {
                            HStack {
                                Image(systemName: "camera.circle.fill")
                                Text("Capture Photo")
                            }
                            .font(WTheme.Typography.headline)
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, WTheme.Spacing.md)
                            .background(WTheme.Colors.primary)
                            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
                        }
                        .disabled(isCaptureInProgress)
                        .padding(.horizontal, WTheme.Spacing.xl)
                    }
                } else {
                    VStack(spacing: WTheme.Spacing.md) {
                        Image(systemName: "camera")
                            .font(.wotannScaled(size: 48))
                            .foregroundColor(WTheme.Colors.textTertiary)

                        Text("Start Camera")
                            .font(WTheme.Typography.headline)
                            .foregroundColor(WTheme.Colors.textPrimary)

                        Text("Use Continuity Camera to capture context for the conversation")
                            .font(WTheme.Typography.subheadline)
                            .foregroundColor(WTheme.Colors.textSecondary)
                            .multilineTextAlignment(.center)

                        Button {
                            startCamera()
                        } label: {
                            Text("Start Capture")
                                .font(WTheme.Typography.headline)
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, WTheme.Spacing.md)
                                .background(WTheme.Colors.primary)
                                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
                        }
                        .padding(.horizontal, WTheme.Spacing.xl)
                    }
                }

                if let error = cameraService.error {
                    Text(error.localizedDescription)
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.error)
                }

                Spacer()
            }
            .padding(.top, WTheme.Spacing.xl)
            .background(WTheme.Colors.background)
            .navigationTitle("Camera Input")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") {
                        cameraService.stopCapture()
                        dismiss()
                    }
                }
            }
        }
    }

    private func startCamera() {
        Task {
            let granted = await cameraService.requestPermission()
            guard granted else { return }
            try? await cameraService.startCapture(rpcClient: connectionManager.rpcClient)
        }
    }

    private func capturePhoto() {
        isCaptureInProgress = true
        Task {
            defer { isCaptureInProgress = false }
            guard let photoData = try? await cameraService.capturePhoto() else { return }
            let base64 = photoData.base64EncodedString()
            _ = try? await connectionManager.rpcClient.send("continuity.photo", params: [
                "photo": .string(base64),
            ])
            dismiss()
        }
    }
}

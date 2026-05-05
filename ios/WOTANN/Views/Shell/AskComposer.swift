import SwiftUI

// MARK: - AskComposer

/// Full-screen sheet for composing a new prompt.
/// Layout:
/// - Top: multi-line text area (autosizes)
/// - Middle: model / provider pickers + Compare / Council toggles
/// - Bottom: prominent primary send button
///
/// Behavior:
/// - Stages the prompt as a `PendingDispatch`.
/// - ChatView consumes the dispatch and sends it through `ChatViewModel`.
/// - After dispatch, the sheet dismisses and focus moves into the live chat.
struct AskComposer: View {
    @EnvironmentObject var appState: AppState
    @EnvironmentObject var connectionManager: ConnectionManager
    @Environment(\.dismiss) private var dismiss

    @State private var promptText: String = ""
    @State private var compareMode: Bool = false
    @State private var councilMode: Bool = false
    @State private var selectedProviderId: String = ""
    @State private var selectedModelId: String = ""
    @FocusState private var promptFocused: Bool
    /// Optional initial text from a Writing Tools / Ask intent payload.
    /// Pre-fills the prompt so the user lands in the composer with their
    /// selection already in place. Cleared by the dispatch handler.
    var initialText: String? = nil
    /// Optional template wrapper applied around `initialText` at mount.
    /// e.g. "Rewrite the following more clearly:\n\n{{text}}". Routed by
    /// the deepLinkDestination on the receiving side.
    var template: String? = nil

    // MARK: - Body

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()

                VStack(spacing: 0) {
                    editor
                    controlsRow
                    sendBar
                }
            }
            .navigationTitle("Ask")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            }
            .onAppear {
                syncSelectionFromAppState()
                // Pre-fill prompt from a Writing Tools / Ask intent
                // payload when present. The template (if provided) wraps
                // the selection so the model sees a clear instruction
                // alongside the user's text.
                if promptText.isEmpty, let initial = initialText, !initial.isEmpty {
                    if let tmpl = template {
                        promptText = tmpl.replacingOccurrences(of: "{{text}}", with: initial)
                    } else {
                        promptText = initial
                    }
                }
                // Autofocus the text editor as soon as the sheet appears.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    promptFocused = true
                }
            }
            .onChange(of: appState.currentProvider) { _, _ in
                syncSelectionFromAppState()
            }
            .onChange(of: appState.currentModel) { _, _ in
                syncSelectionFromAppState()
            }
            .onChange(of: appState.availableProviders) { _, _ in
                syncSelectionFromAppState()
            }
        }
    }

    // MARK: - Editor

    private var editor: some View {
        ZStack(alignment: .topLeading) {
            if promptText.isEmpty {
                Text("What do you want to build?")
                    .font(WTheme.Typography.titleDisplay)
                    .tracking(WTheme.Tracking.titleDisplay)
                    .foregroundColor(WTheme.Colors.textTertiary)
                    .padding(.horizontal, WTheme.Spacing.md + 4)
                    .padding(.top, WTheme.Spacing.md + 8)
                    .accessibilityHidden(true)
            }
            TextEditor(text: $promptText)
                .font(WTheme.Typography.titleDisplay)
                .tracking(WTheme.Tracking.titleDisplay)
                .foregroundColor(WTheme.Colors.textPrimary)
                .scrollContentBackground(.hidden)
                .padding(WTheme.Spacing.md)
                .focused($promptFocused)
                .accessibilityLabel("Prompt")
                .accessibilityHint("Enter your request. Send with the button below.")
        }
        .frame(maxHeight: .infinity)
    }

    // MARK: - Controls Row

    private var controlsRow: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            providerChip
            modelChip
            Spacer()
            Toggle(isOn: $compareMode) { Text("Compare") }
                .toggleStyle(CompactToggleStyle())
                .wotannAccessible(label: "Compare mode", hint: "Run prompt on multiple models side by side")
            Toggle(isOn: $councilMode) { Text("Council") }
                .toggleStyle(CompactToggleStyle())
                .wotannAccessible(label: "Council mode", hint: "Have multiple models deliberate together")
        }
        .padding(.horizontal, WTheme.Spacing.md)
        .padding(.vertical, WTheme.Spacing.sm)
        .background(WTheme.Colors.surface)
        .overlay(
            Rectangle()
                .fill(WTheme.Colors.border)
                .frame(height: WTheme.BorderWidth.hairline),
            alignment: .top
        )
    }

    private var providerChip: some View {
        Menu {
            if selectableProviders.isEmpty {
                Text("No providers")
            } else {
                ForEach(selectableProviders) { provider in
                    Button {
                        selectProvider(provider)
                    } label: {
                        if provider.id == effectiveProviderId {
                            Label(provider.name, systemImage: "checkmark")
                        } else {
                            Text(provider.name)
                        }
                    }
                }
            }
        } label: {
            chipLabel(
                text: providerLabel,
                foreground: WTheme.Colors.primary,
                background: WTheme.Colors.primary.opacity(0.12),
                icon: "chevron.up.chevron.down"
            )
        }
        .disabled(selectableProviders.isEmpty)
        .accessibilityLabel("Provider: \(providerLabel)")
    }

    private var modelChip: some View {
        Menu {
            if selectableModels.isEmpty {
                Text("No models")
            } else {
                ForEach(selectableModels, id: \.self) { model in
                    Button {
                        selectModel(model)
                    } label: {
                        if model == effectiveModelId {
                            Label(model, systemImage: "checkmark")
                        } else {
                            Text(model)
                        }
                    }
                }
            }
        } label: {
            chipLabel(
                text: modelLabel,
                foreground: WTheme.Colors.textSecondary,
                background: WTheme.Colors.surfaceAlt,
                icon: "chevron.up.chevron.down"
            )
        }
        .disabled(selectableModels.isEmpty)
        .accessibilityLabel("Model: \(modelLabel)")
    }

    private func chipLabel(
        text: String,
        foreground: Color,
        background: Color,
        icon: String
    ) -> some View {
        HStack(spacing: WTheme.Spacing.xxs) {
            Text(text)
                .lineLimit(1)
                .truncationMode(.middle)
            Image(systemName: icon)
                .font(.wotannScaled(size: 9, weight: .semibold))
                .accessibilityHidden(true)
        }
        .font(WTheme.Typography.captionStd)
        .tracking(WTheme.Tracking.caption)
        .foregroundColor(foreground)
        .padding(.horizontal, WTheme.Spacing.sm)
        .padding(.vertical, WTheme.Spacing.xxs)
        .background(background)
        .clipShape(Capsule())
    }

    // MARK: - Send Bar

    private var sendBar: some View {
        HStack {
            Button {
                Haptics.shared.buttonTap()
                dispatchPrompt()
            } label: {
                HStack(spacing: WTheme.Spacing.sm) {
                    Text(compareMode || councilMode ? "Dispatch" : "Send")
                        .font(WTheme.Typography.roundedHeadline)
                    Image(systemName: "arrow.up")
                        .font(.wotannScaled(size: 15, weight: .bold))
                }
                .foregroundColor(.white)
                .frame(maxWidth: .infinity, minHeight: 52)
                .background(isSendEnabled ? WTheme.Colors.primary : WTheme.Colors.surfaceAlt)
                .clipShape(Capsule())
            }
            .disabled(!isSendEnabled)
            .animation(WTheme.Animation.quick, value: isSendEnabled)
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.background)
    }

    private var isSendEnabled: Bool {
        !promptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: - Dispatch

    private func dispatchPrompt() {
        let trimmed = promptText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        guard appState.stagePromptDispatch(
            trimmed,
            provider: nonEmpty(effectiveProviderId),
            model: nonEmpty(effectiveModelId)
        ) != nil else { return }
        Haptics.shared.success()
        dismiss()
    }

    // MARK: - Provider Selection

    private var selectableProviders: [ProviderInfo] {
        let configured = appState.availableProviders.filter(\.isConfigured)
        return configured.isEmpty ? appState.availableProviders : configured
    }

    private var selectedProvider: ProviderInfo? {
        if let match = selectableProviders.first(where: { $0.id == selectedProviderId }) {
            return match
        }
        if let current = selectableProviders.first(where: { $0.id == appState.currentProvider }) {
            return current
        }
        return selectableProviders.first
    }

    private var selectableModels: [String] {
        selectedProvider?.models ?? []
    }

    private var effectiveProviderId: String {
        selectedProvider?.id ?? selectedProviderId
    }

    private var effectiveModelId: String {
        if selectableModels.contains(selectedModelId) {
            return selectedModelId
        }
        if let provider = selectedProvider,
           let preferred = preferredModel(for: provider) {
            return preferred
        }
        return selectedModelId.isEmpty ? appState.currentModel : selectedModelId
    }

    private var providerLabel: String {
        selectedProvider?.name ?? (effectiveProviderId.isEmpty ? "Provider" : effectiveProviderId)
    }

    private var modelLabel: String {
        let model = effectiveModelId
        return model.isEmpty ? "Model" : model
    }

    private func syncSelectionFromAppState() {
        if selectedProviderId.isEmpty ||
            !selectableProviders.contains(where: { $0.id == selectedProviderId }) {
            selectedProviderId = selectableProviders.first(where: { $0.id == appState.currentProvider })?.id
                ?? selectableProviders.first?.id
                ?? appState.currentProvider
        }

        guard let provider = selectedProvider else {
            selectedModelId = appState.currentModel
            return
        }

        if selectedModelId.isEmpty || !provider.models.contains(selectedModelId) {
            selectedModelId = preferredModel(for: provider) ?? appState.currentModel
        }
    }

    private func preferredModel(for provider: ProviderInfo) -> String? {
        if provider.models.contains(appState.currentModel) {
            return appState.currentModel
        }
        if let defaultModel = provider.defaultModel,
           !defaultModel.isEmpty {
            return defaultModel
        }
        return provider.models.first
    }

    private func selectProvider(_ provider: ProviderInfo) {
        Haptics.shared.buttonTap()
        selectedProviderId = provider.id
        selectedModelId = preferredModel(for: provider) ?? ""
        applyProviderSelection()
    }

    private func selectModel(_ model: String) {
        Haptics.shared.buttonTap()
        selectedModelId = model
        applyProviderSelection()
    }

    private func applyProviderSelection() {
        let provider = effectiveProviderId
        let model = effectiveModelId

        if !provider.isEmpty {
            appState.currentProvider = provider
        }
        if !model.isEmpty {
            appState.currentModel = model
        }

        guard connectionManager.isConnected,
              !provider.isEmpty,
              !model.isEmpty else { return }

        Task { @MainActor in
            do {
                try await connectionManager.rpcClient.switchProvider(provider, model: model)
                await connectionManager.syncConfigFromDesktop()
            } catch {
                Haptics.shared.error()
            }
        }
    }

    private func nonEmpty(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

// MARK: - CompactToggleStyle

/// A minimal toggle styled as a small capsule. Used in the composer footer.
private struct CompactToggleStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            Haptics.shared.buttonTap()
            configuration.isOn.toggle()
        } label: {
            configuration.label
                .font(WTheme.Typography.captionStd)
                .foregroundColor(configuration.isOn ? .white : WTheme.Colors.textSecondary)
                .padding(.horizontal, WTheme.Spacing.sm)
                .padding(.vertical, WTheme.Spacing.xxs)
                .background(configuration.isOn ? WTheme.Colors.primary : WTheme.Colors.surfaceAlt)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

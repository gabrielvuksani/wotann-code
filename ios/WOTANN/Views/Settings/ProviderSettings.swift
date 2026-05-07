import SwiftUI

// MARK: - ProviderSettings

/// View active providers and their status. The list is sourced from the
/// desktop WOTANN instance via `providers.list` — there is no hardcoded
/// catalog on iOS, so whatever the desktop exposes is what the user sees.
///
/// Polish notes:
/// - Section headers match Settings root.
/// - Provider rows have a consistent leading icon tile rhythm.
/// - "Active" / "Not configured" pill sizing standardized.
struct ProviderSettings: View {
    @EnvironmentObject var appState: AppState
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var selectedProvider: ProviderInfo?
    @State private var statusMessage: String?
    @State private var isRefreshing = false

    var body: some View {
        List {
            capabilityForgeSection

            Section {
                Text("Providers are powered by the desktop daemon's unified ProviderService. Add keys here once paired, then use the same provider from iOS, TUI, and the desktop app.")
                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
            }
            .listRowBackground(Color.clear)

            if appState.availableProviders.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
                        Text("No providers detected")
                            .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textPrimary)
                        Text("Configure providers on your desktop. They'll appear here automatically once the iOS app syncs.")
                            .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textTertiary)
                    }
                    .padding(.vertical, WTheme.Spacing.xs)
                    .listRowBackground(WTheme.Colors.surface)
                } header: {
                    sectionHeader("AVAILABLE PROVIDERS")
                }
            } else {
                Section {
                    ForEach(appState.availableProviders) { provider in
                        ProviderRow(provider: provider, currentProvider: appState.currentProvider) {
                            selectedProvider = provider
                        } onSwitch: {
                            switchProvider(provider)
                        }
                    }
                    .listRowBackground(WTheme.Colors.surface)
                } header: {
                    sectionHeader("AVAILABLE PROVIDERS")
                }
            }

            if let statusMessage {
                Section {
                    Text(statusMessage)
                        .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)
                }
                .listRowBackground(WTheme.Colors.surface)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Providers")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    refreshProviders()
                } label: {
                    if isRefreshing {
                        ProgressView()
                    } else {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                .disabled(isRefreshing || !connectionManager.isConnected)
                .accessibilityLabel("Refresh providers")
            }
        }
        .sheet(item: $selectedProvider) { provider in
            ProviderCredentialSheet(
                provider: provider,
                currentProvider: appState.currentProvider,
                isConnected: connectionManager.isConnected,
                onSave: { token, method in saveCredential(provider: provider, token: token, method: method) },
                onTest: { testCredential(provider) },
                onDelete: { deleteCredential(provider) },
                onSwitch: { switchProvider(provider) }
            )
            .presentationDetents([.medium, .large])
        }
    }

    private var capabilityForgeSection: some View {
        Section {
            VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "server.rack")
                        .font(.wotannScaled(size: 22, weight: .semibold))
                        .foregroundStyle(WTheme.Gradients.primary)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                        Text("Provider Forge")
                            .font(.wotannScaled(size: 18, weight: .bold, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textPrimary)
                        Text("NVIDIA, Copilot, Hugging Face, Ollama, and every OpenAI-compatible model route through one daemon catalog.")
                            .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                }

                HStack(spacing: WTheme.Spacing.xs) {
                    capabilityPill("NVIDIA", configured: hasProvider("nvidia"))
                    capabilityPill("Copilot", configured: hasProvider("copilot"))
                    capabilityPill("HF Local", configured: hasProvider("huggingface") || hasProvider("ollama"))
                }
            }
            .padding(.vertical, WTheme.Spacing.xs)
        }
        .listRowBackground(WTheme.Colors.surface)
    }

    private func capabilityPill(_ label: String, configured: Bool) -> some View {
        Text(label)
            .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
            .foregroundStyle(configured ? WTheme.Colors.success : WTheme.Colors.textTertiary)
            .padding(.horizontal, WTheme.Spacing.sm)
            .padding(.vertical, 5)
            .background((configured ? WTheme.Colors.success : WTheme.Colors.textTertiary).opacity(0.12))
            .clipShape(Capsule())
    }

    private func hasProvider(_ id: String) -> Bool {
        appState.availableProviders.contains { provider in
            provider.id.lowercased() == id && provider.isConfigured
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }

    private func refreshProviders() {
        isRefreshing = true
        statusMessage = "Refreshing providers from the desktop daemon..."
        Task { @MainActor in
            do {
                try await connectionManager.rpcClient.refreshProviders()
                await appState.syncFromDesktop(using: connectionManager.rpcClient)
                statusMessage = "Provider catalog refreshed."
                HapticService.shared.trigger(.success)
            } catch {
                statusMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
            isRefreshing = false
        }
    }

    private func saveCredential(provider: ProviderInfo, token: String, method: String) {
        statusMessage = "Saving \(provider.name) credential..."
        Task { @MainActor in
            do {
                try await connectionManager.rpcClient.saveProviderCredential(
                    providerId: provider.id,
                    method: method,
                    token: token,
                    label: "\(provider.name) from iOS"
                )
                await appState.syncFromDesktop(using: connectionManager.rpcClient)
                statusMessage = "\(provider.name) is configured."
                selectedProvider = nil
                HapticService.shared.trigger(.success)
            } catch {
                statusMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
        }
    }

    private func testCredential(_ provider: ProviderInfo) {
        statusMessage = "Testing \(provider.name)..."
        Task { @MainActor in
            do {
                let result = try await connectionManager.rpcClient.testProviderCredential(providerId: provider.id)
                let ok = result["ok"]?.boolValue ?? result["success"]?.boolValue ?? false
                statusMessage = ok ? "\(provider.name) credential works." : "\(provider.name) test completed; refresh provider details for model status."
                HapticService.shared.trigger(ok ? .success : .warning)
            } catch {
                statusMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
        }
    }

    private func deleteCredential(_ provider: ProviderInfo) {
        statusMessage = "Removing \(provider.name) credential..."
        Task { @MainActor in
            do {
                try await connectionManager.rpcClient.deleteProviderCredential(providerId: provider.id)
                await appState.syncFromDesktop(using: connectionManager.rpcClient)
                statusMessage = "\(provider.name) credential removed."
                selectedProvider = nil
                HapticService.shared.trigger(.success)
            } catch {
                statusMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
        }
    }

    private func switchProvider(_ provider: ProviderInfo) {
        guard let model = provider.defaultModel ?? provider.models.first else {
            statusMessage = "\(provider.name) has no discovered models yet. Refresh or test its credential."
            HapticService.shared.trigger(.warning)
            return
        }
        statusMessage = "Switching to \(provider.name) / \(model)..."
        Task { @MainActor in
            do {
                try await connectionManager.rpcClient.switchProvider(provider.id, model: model)
                appState.currentProvider = provider.id
                appState.currentModel = model
                statusMessage = "Active model: \(provider.name) / \(model)"
                HapticService.shared.trigger(.success)
            } catch {
                statusMessage = error.localizedDescription
                HapticService.shared.trigger(.error)
            }
        }
    }
}

// MARK: - ProviderRow

private struct ProviderRow: View {
    let provider: ProviderInfo
    let currentProvider: String
    let onConfigure: () -> Void
    let onSwitch: () -> Void

    var body: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            Image(systemName: iconName(for: provider.name))
                .font(.wotannScaled(size: 18, weight: .semibold))
                .foregroundStyle(WTheme.Colors.provider(provider.name))
                .frame(width: 36, height: 36)
                .background(WTheme.Colors.provider(provider.name).opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: WTheme.Spacing.xxs) {
                Text(provider.name)
                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                Text(subtitle(for: provider))
                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .lineLimit(1)
            }

            Spacer()

            let isActive = currentProvider.lowercased() == provider.id.lowercased()
                || currentProvider.lowercased() == provider.name.lowercased()
            if isActive {
                Text("Active")
                    .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.success)
                    .padding(.horizontal, WTheme.Spacing.sm)
                    .padding(.vertical, 4)
                    .background(WTheme.Colors.success.opacity(0.15))
                    .clipShape(Capsule())
            } else if !provider.isConfigured {
                Text("Not configured")
                    .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .padding(.horizontal, WTheme.Spacing.sm)
                    .padding(.vertical, 4)
                    .background(WTheme.Colors.textTertiary.opacity(0.12))
                    .clipShape(Capsule())
            } else {
                Button("Use") {
                    onSwitch()
                }
                .font(.wotannScaled(size: 11, weight: .semibold, design: .rounded))
                .buttonStyle(.borderless)
            }

            Button {
                onConfigure()
            } label: {
                Image(systemName: "slider.horizontal.3")
                    .font(.wotannScaled(size: 14, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.textSecondary)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Configure \(provider.name)")
        }
        .padding(.vertical, WTheme.Spacing.xxs)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(provider.name), \(subtitle(for: provider))")
    }

    private func subtitle(for provider: ProviderInfo) -> String {
        if let defaultModel = provider.defaultModel, !defaultModel.isEmpty {
            return defaultModel
        }
        if !provider.models.isEmpty {
            return "\(provider.models.count) model\(provider.models.count == 1 ? "" : "s")"
        }
        return provider.id
    }

    private func iconName(for providerName: String) -> String {
        switch providerName.lowercased() {
        case "anthropic": return "brain"
        case "openai": return "sparkles"
        case "google", "gemini": return "globe"
        case "groq": return "bolt"
        case "ollama": return "desktopcomputer"
        case "deepseek": return "magnifyingglass"
        case "mistral": return "wind"
        case "openrouter": return "arrow.triangle.branch"
        case "nvidia": return "cpu"
        case "huggingface", "hugging face": return "face.smiling"
        case "copilot", "github copilot": return "chevron.left.forwardslash.chevron.right"
        case "xai", "grok": return "xmark.circle"
        case "cohere": return "circle.grid.3x3"
        case "together": return "person.2"
        default: return "circle.hexagongrid"
        }
    }
}

private struct ProviderCredentialSheet: View {
    let provider: ProviderInfo
    let currentProvider: String
    let isConnected: Bool
    let onSave: (String, String) -> Void
    let onTest: () -> Void
    let onDelete: () -> Void
    let onSwitch: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var token = ""
    @State private var selectedMethod: String

    init(
        provider: ProviderInfo,
        currentProvider: String,
        isConnected: Bool,
        onSave: @escaping (String, String) -> Void,
        onTest: @escaping () -> Void,
        onDelete: @escaping () -> Void,
        onSwitch: @escaping () -> Void
    ) {
        self.provider = provider
        self.currentProvider = currentProvider
        self.isConnected = isConnected
        self.onSave = onSave
        self.onTest = onTest
        self.onDelete = onDelete
        self.onSwitch = onSwitch
        _selectedMethod = State(initialValue: Self.defaultCredentialMethod(for: provider))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                        Text(provider.name)
                            .font(.wotannScaled(size: 24, weight: .bold, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textPrimary)
                        Text(providerDescription)
                            .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    .padding(.vertical, WTheme.Spacing.xs)
                }
                .listRowBackground(Color.clear)

                Section {
                    if credentialMethods.count > 1 {
                        Picker("Auth method", selection: $selectedMethod) {
                            ForEach(credentialMethods, id: \.self) { method in
                                Text(methodLabel(method)).tag(method)
                            }
                        }
                        .pickerStyle(.segmented)
                    }

                    if requiresCredential {
                        SecureField(apiKeyPlaceholder, text: $token)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(WTheme.Typography.code)

                        Button {
                            onSave(token.trimmingCharacters(in: .whitespacesAndNewlines), selectedMethod)
                        } label: {
                            Label("Save \(methodLabel(selectedMethod))", systemImage: "key.fill")
                        }
                        .disabled(!canSave)
                    } else {
                        Label("\(methodLabel(selectedMethod)) is discovered from the paired desktop. No pasted key is required.", systemImage: "desktopcomputer")
                            .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                } header: {
                    Text("Credential")
                } footer: {
                    Text(credentialFooter)
                }
                .listRowBackground(WTheme.Colors.surface)

                Section {
                    Button {
                        onTest()
                    } label: {
                        Label("Test Credential", systemImage: "checkmark.seal")
                    }
                    .disabled(!isConnected || !provider.isConfigured)

                    Button {
                        onSwitch()
                    } label: {
                        Label("Use \(provider.name)", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .disabled(!isConnected || !provider.isConfigured || provider.models.isEmpty)

                    Button(role: .destructive) {
                        onDelete()
                    } label: {
                        Label("Remove Credential", systemImage: "trash")
                    }
                    .disabled(!isConnected || !provider.isConfigured)
                } header: {
                    Text("Actions")
                }
                .listRowBackground(WTheme.Colors.surface)

                if !provider.models.isEmpty {
                    Section {
                        ForEach(provider.models.prefix(12), id: \.self) { model in
                            Text(model)
                                .font(WTheme.Typography.code)
                                .foregroundStyle(model == provider.defaultModel ? WTheme.Colors.primary : WTheme.Colors.textSecondary)
                        }
                    } header: {
                        Text("Discovered Models")
                    }
                    .listRowBackground(WTheme.Colors.surface)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(WTheme.Colors.background)
            .navigationTitle("Provider")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private var canSave: Bool {
        requiresCredential && isConnected && !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var requiresCredential: Bool {
        selectedMethod != "local" && selectedMethod != "cli"
    }

    private var credentialMethods: [String] {
        let supported = provider.supportedMethods
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { ["apiKey", "oauth", "subscription", "local", "cli"].contains($0) }
        if !supported.isEmpty { return supported }
        switch provider.id.lowercased() {
        case "ollama":
            return ["local"]
        case "copilot":
            return ["oauth", "apiKey"]
        default:
            return ["apiKey"]
        }
    }

    private var apiKeyPlaceholder: String {
        switch selectedMethod {
        case "oauth":
            return provider.id.lowercased() == "copilot"
                ? "GitHub token with Copilot access"
                : "\(provider.name) OAuth token"
        case "subscription":
            return "\(provider.name) subscription token"
        default:
            switch provider.id.lowercased() {
            case "nvidia": return "NVIDIA_API_KEY or NGC_API_KEY"
            case "huggingface": return "HF_TOKEN"
            case "openrouter": return "OPENROUTER_API_KEY"
            case "copilot": return "GitHub token with Copilot access"
            default: return "\(provider.name) API key"
            }
        }
    }

    private var credentialFooter: String {
        if requiresCredential {
            let docs = provider.docsUrl.map { " Docs: \($0)" } ?? ""
            return "Saved on the paired desktop as \(methodLabel(selectedMethod).lowercased()) via ProviderService, using the same credential path as the TUI.\(docs)"
        }
        return "Use Refresh to discover local models from the desktop daemon, then make this provider active from Actions."
    }

    private var providerDescription: String {
        switch provider.id.lowercased() {
        case "nvidia":
            return "OpenAI-compatible access to NVIDIA API Catalog models."
        case "copilot":
            return "GitHub Copilot subscription models. Prefer `wotann login copilot` on desktop when using device-code auth."
        case "huggingface":
            return "Hugging Face Inference Providers and local-model catalog visibility."
        case "ollama":
            return "Local Ollama models are discovered from your desktop host; no API key is required."
        default:
            return provider.isConfigured ? "Configured on the desktop daemon." : "Paste a credential to configure this provider."
        }
    }

    private func methodLabel(_ method: String) -> String {
        switch method {
        case "apiKey": return "API Key"
        case "oauth": return "OAuth Token"
        case "subscription": return "Subscription"
        case "local": return "Local Runtime"
        case "cli": return "CLI Login"
        default: return method
        }
    }

    private static func defaultCredentialMethod(for provider: ProviderInfo) -> String {
        if let existing = provider.credentialMethod,
           provider.supportedMethods.contains(existing) || provider.supportedMethods.isEmpty {
            return existing
        }
        if provider.id.lowercased() == "copilot", provider.supportedMethods.contains("oauth") {
            return "oauth"
        }
        if provider.id.lowercased() == "ollama", provider.supportedMethods.contains("local") {
            return "local"
        }
        if provider.supportedMethods.contains("apiKey") { return "apiKey" }
        if provider.supportedMethods.contains("oauth") { return "oauth" }
        if provider.supportedMethods.contains("subscription") { return "subscription" }
        if provider.supportedMethods.contains("cli") { return "cli" }
        if provider.supportedMethods.contains("local") { return "local" }
        switch provider.id.lowercased() {
        case "ollama": return "local"
        case "copilot": return "oauth"
        default: return "apiKey"
        }
    }
}

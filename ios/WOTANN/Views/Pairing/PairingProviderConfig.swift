import SwiftUI

// MARK: - PairingProviderConfig
//
// V9 R-04 — Provider selection screen surfaced when the user chooses
// "Continue without pairing" from `PairingView`. Without a paired
// desktop the iOS app cannot rely on `providers.snapshot` to discover
// what's available, so we present a minimal hand-curated catalog of
// the 6 most common providers (Anthropic / OpenAI / Google / Groq /
// Ollama / OpenRouter) and let the user pick one. The selection is
// persisted to UserDefaults under `pendingProviderId` /
// `pendingProviderApiKey` so that whenever the user later pairs a
// desktop, the pairing handler can replay the selection through
// `RPCClient.saveProviderCredential` + `switchProvider`. This is the
// "no desktop" provisioning path described in V9 R-04.
//
// Polish notes:
// - Tokenized typography. Section eyebrows match the rest of the app.
// - Provider rows have a clearer "selected" outline using `Radius.lg`
//   to match Settings list items.
// - Action buttons standardized to 50pt min height.
struct PairingProviderConfig: View {
    @Environment(\.dismiss) private var dismiss
    @AppStorage("pendingProviderId") private var pendingProviderId: String = ""
    @State private var apiKey: String = ""
    @State private var selection: ProviderOption.ID = ProviderOption.catalog.first?.id ?? ""
    @State private var saved: Bool = false

    /// Optional callback fired after the user commits a selection.
    var onComplete: (() -> Void)?

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [
                        WTheme.Colors.background,
                        WTheme.Colors.primary.opacity(0.05),
                        WTheme.Colors.background,
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(spacing: WTheme.Spacing.lg) {
                        headerSection
                        providerListSection
                        apiKeyFieldSection
                        actionButtons

                        if saved {
                            HStack(spacing: WTheme.Spacing.xs) {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.wotannScaled(size: 13, weight: .semibold))
                                    .foregroundStyle(WTheme.Colors.success)
                                Text("Saved. We'll send this to your desktop the moment you pair.")
                                    .multilineTextAlignment(.leading)
                                    .font(.wotannScaled(size: 13, weight: .medium, design: .rounded))
                                    .foregroundStyle(WTheme.Colors.success)
                            }
                            .padding(.horizontal, WTheme.Spacing.xl)
                        }

                        Spacer(minLength: WTheme.Spacing.xl)
                    }
                    .padding(.top, WTheme.Spacing.lg)
                }
            }
            .navigationTitle("Choose Provider")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if !pendingProviderId.isEmpty,
                   ProviderOption.catalog.contains(where: { $0.id == pendingProviderId }) {
                    selection = pendingProviderId
                }
                apiKey = readStagedKey(for: selection)
            }
            .onChange(of: selection) { _, newId in
                apiKey = readStagedKey(for: newId)
                saved = false
            }
        }
    }

    // MARK: - Header

    private var headerSection: some View {
        VStack(spacing: WTheme.Spacing.sm) {
            Image(systemName: "key.horizontal.fill")
                .font(.wotannScaled(size: 36, weight: .semibold))
                .foregroundStyle(WTheme.Colors.primary)
                .accessibilityHidden(true)

            Text("Pick a Provider")
                .font(.wotannScaled(size: 22, weight: .bold, design: .rounded))
                .tracking(WTheme.Tracking.titleDisplay)
                .foregroundStyle(WTheme.Colors.textPrimary)

            Text("No desktop? No problem. Choose how WOTANN should call models. We'll save this and apply it when you pair a Mac later.")
                .multilineTextAlignment(.center)
                .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textTertiary)
                .padding(.horizontal, WTheme.Spacing.xl)
        }
    }

    // MARK: - Provider List

    private var providerListSection: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("AVAILABLE PROVIDERS")
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)
                .padding(.horizontal, WTheme.Spacing.xl)

            VStack(spacing: WTheme.Spacing.xs) {
                ForEach(ProviderOption.catalog) { option in
                    Button {
                        HapticService.shared.trigger(.buttonTap)
                        selection = option.id
                    } label: {
                        HStack(spacing: WTheme.Spacing.md) {
                            Image(systemName: option.icon)
                                .font(.wotannScaled(size: 18, weight: .semibold))
                                .foregroundStyle(option.tint)
                                .frame(width: 36, height: 36)
                                .background(option.tint.opacity(0.12))
                                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm, style: .continuous))
                                .accessibilityHidden(true)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.displayName)
                                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                                    .foregroundStyle(WTheme.Colors.textPrimary)
                                Text(option.subtitle)
                                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                                    .foregroundStyle(WTheme.Colors.textTertiary)
                                    .lineLimit(1)
                            }

                            Spacer()

                            if selection == option.id {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.wotannScaled(size: 20, weight: .semibold))
                                    .foregroundStyle(WTheme.Colors.primary)
                                    .transition(.scale.combined(with: .opacity))
                            }
                        }
                        .padding(WTheme.Spacing.md)
                        .frame(minHeight: 64)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(WTheme.Colors.surface)
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous)
                                .stroke(
                                    selection == option.id
                                        ? WTheme.Colors.primary
                                        : WTheme.Colors.border,
                                    lineWidth: selection == option.id
                                        ? WTheme.BorderWidth.thick
                                        : WTheme.BorderWidth.hairline
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(option.displayName) provider")
                    .accessibilityHint(option.subtitle)
                    .accessibilityAddTraits(selection == option.id ? .isSelected : [])
                    .animation(WTheme.Animation.smooth, value: selection)
                }
            }
            .padding(.horizontal, WTheme.Spacing.xl)
        }
    }

    // MARK: - API Key Field

    @ViewBuilder
    private var apiKeyFieldSection: some View {
        if let option = ProviderOption.catalog.first(where: { $0.id == selection }),
           option.requiresKey {
            VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
                Text(option.keyLabel.uppercased())
                    .font(.wotannScaled(size: 12, weight: .semibold))
                    .tracking(WTheme.Tracking.wide)
                    .foregroundStyle(WTheme.Colors.textTertiary)

                SecureField(option.keyPlaceholder, text: $apiKey)
                    .textFieldStyle(.roundedBorder)
                    .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onChange(of: apiKey) { _, _ in saved = false }
            }
            .padding(.horizontal, WTheme.Spacing.xl)
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    // MARK: - Action Buttons

    private var actionButtons: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            Button {
                HapticService.shared.trigger(.buttonTap)
                pendingProviderId = ""
                onComplete?()
                dismiss()
            } label: {
                Text("Skip for now")
                    .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(WTheme.Colors.surface)
                    .foregroundStyle(WTheme.Colors.textSecondary)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous)
                            .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.regular)
                    )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Skip provider selection for now")

            Button {
                HapticService.shared.trigger(.taskComplete)
                pendingProviderId = selection
                writeStagedKey(apiKey, for: selection)
                saved = true
                onComplete?()
                dismiss()
            } label: {
                Text("Save & Continue")
                    .font(.wotannScaled(size: 16, weight: .semibold, design: .rounded))
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(needsKeyButMissing ? WTheme.Colors.primary.opacity(0.4) : WTheme.Colors.primary)
                    .foregroundStyle(.white)
                    .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md, style: .continuous))
                    .shadow(
                        color: needsKeyButMissing ? .clear : WTheme.Colors.primary.opacity(0.25),
                        radius: 12, x: 0, y: 4
                    )
            }
            .buttonStyle(.plain)
            .disabled(needsKeyButMissing)
            .accessibilityLabel("Save provider selection and continue")
        }
        .padding(.horizontal, WTheme.Spacing.xl)
    }

    // MARK: - Helpers

    /// True when the selected provider requires a key but the field is empty.
    private var needsKeyButMissing: Bool {
        guard let option = ProviderOption.catalog.first(where: { $0.id == selection }) else {
            return false
        }
        return option.requiresKey && apiKey.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Per-provider UserDefaults key for the staged credential.
    private func stagedKey(for providerId: String) -> String {
        "pendingProviderApiKey.\(providerId)"
    }

    private func readStagedKey(for providerId: String) -> String {
        UserDefaults.standard.string(forKey: stagedKey(for: providerId)) ?? ""
    }

    private func writeStagedKey(_ value: String, for providerId: String) {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty {
            UserDefaults.standard.removeObject(forKey: stagedKey(for: providerId))
        } else {
            UserDefaults.standard.set(trimmed, forKey: stagedKey(for: providerId))
        }
    }
}

// MARK: - ProviderOption

/// Hand-curated minimal provider catalog for the no-desktop path.
private struct ProviderOption: Identifiable, Equatable {
    let id: String           // matches desktop `providerId`
    let displayName: String
    let subtitle: String
    let icon: String         // SF Symbol
    let tint: Color
    let requiresKey: Bool
    let keyLabel: String
    let keyPlaceholder: String

    static let catalog: [ProviderOption] = [
        ProviderOption(
            id: "anthropic",
            displayName: "Anthropic",
            subtitle: "Claude — Sonnet, Opus, Haiku",
            icon: "brain",
            tint: WTheme.Colors.provider("anthropic"),
            requiresKey: true,
            keyLabel: "Anthropic API Key",
            keyPlaceholder: "sk-ant-..."
        ),
        ProviderOption(
            id: "openai",
            displayName: "OpenAI",
            subtitle: "GPT-4, GPT-5, o-series",
            icon: "sparkles",
            tint: WTheme.Colors.provider("openai"),
            requiresKey: true,
            keyLabel: "OpenAI API Key",
            keyPlaceholder: "sk-..."
        ),
        // Gap-2 fix: id is "gemini" (matches daemon provider-service spec).
        ProviderOption(
            id: "gemini",
            displayName: "Google",
            subtitle: "Gemini 2.5, Flash",
            icon: "globe",
            tint: WTheme.Colors.provider("gemini"),
            requiresKey: true,
            keyLabel: "Google AI Key",
            keyPlaceholder: "AIza..."
        ),
        ProviderOption(
            id: "groq",
            displayName: "Groq",
            subtitle: "Fast Llama / Mixtral",
            icon: "bolt",
            tint: WTheme.Colors.provider("groq"),
            requiresKey: true,
            keyLabel: "Groq API Key",
            keyPlaceholder: "gsk_..."
        ),
        ProviderOption(
            id: "openrouter",
            displayName: "OpenRouter",
            subtitle: "Multi-provider routing",
            icon: "arrow.triangle.branch",
            tint: WTheme.Colors.provider("openrouter"),
            requiresKey: true,
            keyLabel: "OpenRouter Key",
            keyPlaceholder: "sk-or-..."
        ),
        ProviderOption(
            id: "ollama",
            displayName: "Ollama (on-device)",
            subtitle: "Local — no key needed",
            icon: "desktopcomputer",
            tint: WTheme.Colors.provider("ollama"),
            requiresKey: false,
            keyLabel: "",
            keyPlaceholder: ""
        ),
    ]
}

// MARK: - Preview

#Preview {
    PairingProviderConfig()
}

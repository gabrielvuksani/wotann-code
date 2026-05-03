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

    var body: some View {
        List {
            Section {
                Text("Providers are configured on your desktop WOTANN instance. This view shows which providers are currently active.")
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
                        ProviderRow(provider: provider, currentProvider: appState.currentProvider)
                    }
                    .listRowBackground(WTheme.Colors.surface)
                } header: {
                    sectionHeader("AVAILABLE PROVIDERS")
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Providers")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }
}

// MARK: - ProviderRow

private struct ProviderRow: View {
    let provider: ProviderInfo
    let currentProvider: String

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

            if currentProvider.lowercased() == provider.id.lowercased()
                || currentProvider.lowercased() == provider.name.lowercased() {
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
            }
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
        case "xai", "grok": return "xmark.circle"
        case "cohere": return "circle.grid.3x3"
        case "together": return "person.2"
        default: return "circle.hexagongrid"
        }
    }
}

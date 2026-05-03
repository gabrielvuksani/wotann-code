import SwiftUI

// MARK: - AppearanceSettings

/// Theme, font, and display settings.
///
/// Polish notes:
/// - Section headers now use the same uppercase eyebrow pattern as the
///   Settings root so this subpage doesn't feel like a different app.
/// - Preview block has consistent typography rhythm.
struct AppearanceSettings: View {
    @AppStorage("colorScheme") private var theme = "dark"
    @AppStorage("fontSize") private var fontSize: Double = 15
    @AppStorage("showProviderBadges") private var showProviderBadges = true
    @AppStorage("compactMessages") private var compactMessages = false

    var body: some View {
        List {
            // Theme
            Section {
                Picker("Color Scheme", selection: $theme) {
                    Text("Dark").tag("dark")
                    Text("Light").tag("light")
                    Text("System").tag("system")
                }
                .pickerStyle(.segmented)
                .listRowBackground(WTheme.Colors.surface)
                .accessibilityLabel("Color scheme")
            } header: {
                sectionHeader("THEME")
            }

            // Typography
            Section {
                VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                    HStack {
                        Text("Font Size")
                            .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                            .foregroundStyle(WTheme.Colors.textPrimary)
                        Spacer()
                        Text("\(Int(fontSize))pt")
                            .font(.wotannScaled(size: 14, weight: .medium, design: .monospaced))
                            .foregroundStyle(WTheme.Colors.textSecondary)
                    }
                    Slider(value: $fontSize, in: 12...20, step: 1)
                        .tint(WTheme.Colors.primary)
                        .accessibilityLabel("Font size: \(Int(fontSize)) points")
                }
                .padding(.vertical, WTheme.Spacing.xs)
                .listRowBackground(WTheme.Colors.surface)

                // Preview
                VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
                    Text("PREVIEW")
                        .font(.wotannScaled(size: 11, weight: .semibold))
                        .tracking(WTheme.Tracking.wide)
                        .foregroundStyle(WTheme.Colors.textTertiary)

                    Text("The quick brown fox jumps over the lazy dog.")
                        // T7.6 — Dynamic Type cleanup. `wotannScaled` preserves
                        // the slider's chosen base size while honouring the
                        // user's accessibility content-size category.
                        .font(.wotannScaled(size: fontSize))
                        .foregroundStyle(WTheme.Colors.textPrimary)

                    Text("func greet() { print(\"Hello\") }")
                        .font(.wotannScaled(size: fontSize - 1, design: .monospaced))
                        .foregroundStyle(WTheme.Colors.primary)
                }
                .padding(.vertical, WTheme.Spacing.xs)
                .listRowBackground(WTheme.Colors.surface)
            } header: {
                sectionHeader("TYPOGRAPHY")
            }

            // Display
            Section {
                Toggle("Show Provider Badges", isOn: $showProviderBadges)
                    .tint(WTheme.Colors.primary)
                    .listRowBackground(WTheme.Colors.surface)
                    .accessibilityHint("Show colored badges next to each provider's models")

                Toggle("Compact Messages", isOn: $compactMessages)
                    .tint(WTheme.Colors.primary)
                    .listRowBackground(WTheme.Colors.surface)
                    .accessibilityHint("Reduce spacing between chat messages")
            } header: {
                sectionHeader("DISPLAY")
            } footer: {
                Text("Compact mode reduces spacing in chat — useful on smaller screens.")
                    .font(.wotannScaled(size: 11, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(WTheme.Colors.background)
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Standardized small uppercase eyebrow — matches the Settings root's
    /// section header pattern so subpages don't feel disjoint.
    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .font(.wotannScaled(size: 12, weight: .semibold))
            .tracking(WTheme.Tracking.wide)
            .textCase(.uppercase)
    }
}

#Preview {
    NavigationStack {
        AppearanceSettings()
    }
    .preferredColorScheme(.dark)
}

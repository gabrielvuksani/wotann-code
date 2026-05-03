import SwiftUI

// MARK: - AboutView

/// App info, version, and links.
///
/// Polish notes:
/// - Tokenized typography. Logo gently breathes (respects reduce-motion).
/// - Section eyebrows match the Settings root pattern (small uppercase).
/// - Detail rows use consistent monospaced version values.
struct AboutView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var logoScale: CGFloat = 0.95

    var body: some View {
        ScrollView {
            VStack(spacing: WTheme.Spacing.xl) {
                Spacer(minLength: WTheme.Spacing.xl)

                // Logo block
                VStack(spacing: WTheme.Spacing.md) {
                    WLogo(size: 64, glowRadius: 16)
                        .scaleEffect(logoScale)
                        .accessibilityHidden(true)

                    Text("WOTANN")
                        .font(.wotannScaled(size: 36, weight: .black, design: .rounded))
                        .tracking(WTheme.Tracking.displayLarge)
                        .foregroundStyle(WTheme.Colors.textPrimary)

                    Text("The All-Father of AI")
                        .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)
                }

                // Version info card
                aboutCard(eyebrow: "RELEASE") {
                    VStack(spacing: WTheme.Spacing.sm) {
                        AboutDetailRow(label: "Version", value: appVersion)
                        Divider().background(WTheme.Colors.border)
                        AboutDetailRow(label: "Build", value: appBuild)
                        Divider().background(WTheme.Colors.border)
                        AboutDetailRow(label: "Platform", value: "iOS 18+")
                        Divider().background(WTheme.Colors.border)
                        AboutDetailRow(label: "Framework", value: "SwiftUI")
                    }
                }

                // Description card
                aboutCard(eyebrow: "ABOUT") {
                    Text("WOTANN is a unified AI agent harness that connects to 11+ providers. This companion app gives you remote control over your desktop instance — dispatch tasks, monitor agents, track costs, and chat from anywhere.")
                        .font(.wotannScaled(size: 14, weight: .regular, design: .rounded))
                        .foregroundStyle(WTheme.Colors.textSecondary)
                        .lineSpacing(4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                // Links card
                aboutCard(eyebrow: "RESOURCES") {
                    VStack(spacing: WTheme.Spacing.xs) {
                        linkRow(title: "Website", url: "https://wotann.com", icon: "globe")
                        linkRow(title: "GitHub", url: "https://github.com/wotann", icon: "chevron.left.forwardslash.chevron.right")
                        linkRow(title: "Documentation", url: "https://docs.wotann.com", icon: "book")
                    }
                }

                // H-K8 fix: Open Source Acknowledgements.
                aboutCard(eyebrow: "ATTRIBUTIONS") {
                    NavigationLink(destination: OpenSourceLicensesView()) {
                        HStack(spacing: WTheme.Spacing.sm) {
                            Image(systemName: "scroll")
                                .font(.wotannScaled(size: 16, weight: .medium))
                                .foregroundStyle(WTheme.Colors.primary)
                                .frame(width: 24)
                                .accessibilityHidden(true)
                            Text("Open Source Licenses")
                                .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                                .foregroundStyle(WTheme.Colors.textPrimary)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.wotannScaled(size: 12, weight: .semibold))
                                .foregroundStyle(WTheme.Colors.textTertiary)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 32)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open source licenses")
                }

                // Credits
                Text("Built with care by Gabriel Vuksani")
                    .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textTertiary)

                Spacer(minLength: WTheme.Spacing.xl)
            }
            .padding()
        }
        .background(WTheme.Colors.background)
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            guard !reduceMotion else {
                logoScale = 1.0
                return
            }
            withAnimation(.easeInOut(duration: 2).repeatForever(autoreverses: true)) {
                logoScale = 1.05
            }
        }
    }

    private var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"
    }

    private var appBuild: String {
        Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
    }

    /// Standardized card surface so AboutView's sections share the rhythm
    /// used elsewhere in the app (eyebrow + surface card + hairline border).
    private func aboutCard<Content: View>(
        eyebrow: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text(eyebrow)
                .font(.wotannScaled(size: 12, weight: .semibold))
                .tracking(WTheme.Tracking.wide)
                .foregroundStyle(WTheme.Colors.textTertiary)

            content()
                .padding(WTheme.Spacing.md)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(WTheme.Colors.surface)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                        .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
                )
        }
    }

    private func linkRow(title: String, url: String, icon: String) -> some View {
        Link(destination: URL(string: url)!) {
            HStack(spacing: WTheme.Spacing.sm) {
                Image(systemName: icon)
                    .font(.wotannScaled(size: 16, weight: .medium))
                    .foregroundStyle(WTheme.Colors.primary)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.wotannScaled(size: 15, weight: .regular, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(.wotannScaled(size: 12, weight: .semibold))
                    .foregroundStyle(WTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 32)
        }
        .accessibilityLabel("\(title), opens in browser")
    }
}

// MARK: - AboutDetailRow (local — version/build/platform pairs)
//
// Round 63 turn-28: renamed from `DetailRow` to avoid an iOS-build
// "invalid redeclaration" against the existing internal `DetailRow`
// in AgentDetailView.swift. Even though this declaration is `private`
// (file-scope), Swift 6 strict module checks flagged the name
// overlap. AboutDetailRow is unique to this file.

private struct AboutDetailRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack {
            Text(label)
                .font(.wotannScaled(size: 14, weight: .medium, design: .rounded))
                .foregroundStyle(WTheme.Colors.textSecondary)
            Spacer()
            Text(value)
                .font(.wotannScaled(size: 14, weight: .regular, design: .monospaced))
                .foregroundStyle(WTheme.Colors.textPrimary)
        }
    }
}

#Preview {
    NavigationStack {
        AboutView()
    }
    .preferredColorScheme(.dark)
}

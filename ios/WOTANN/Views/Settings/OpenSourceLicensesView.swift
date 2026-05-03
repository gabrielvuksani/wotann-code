import SwiftUI

// MARK: - OpenSourceLicensesView (H-K8 fix)

/// Acknowledgements screen — every third-party Swift package + native
/// component bundled into the WOTANN iOS binary. Apple App Review expects
/// MIT/Apache/BSD-licensed code to be attributable from inside the app
/// itself (not just on a website). This view renders that list with the
/// project URL + license SPDX identifier.
///
/// Maintenance: when adding a new Swift Package via Xcode, mirror it
/// here so the next App Review submission stays compliant. The list is
/// alphabetical by package name to make additions self-merging.
///
/// Polish notes:
/// - Tokenized typography. License pill matches Settings root chips.
/// - Card style aligns with AboutView so the two share a feel.
struct OpenSourceLicensesView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text(
                    "WOTANN bundles the open-source projects below. Each appears under the terms of its own license — we acknowledge their authors gratefully and incorporate their code per the SPDX identifier shown."
                )
                .font(.wotannScaled(size: 13, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textSecondary)
                .lineSpacing(4)
                .padding(.bottom, WTheme.Spacing.sm)

                ForEach(Self.entries, id: \.name) { entry in
                    LicenseRow(entry: entry)
                }
            }
            .padding()
        }
        .background(WTheme.Colors.background)
        .navigationTitle("Open Source Licenses")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// SPDX-identifier license catalogue, alphabetically sorted.
    /// When adding a Swift Package or vendored library, append here.
    static let entries: [LicenseEntry] = [
        LicenseEntry(
            name: "MLX",
            license: "MIT",
            authors: "Apple Inc.",
            url: "https://github.com/ml-explore/mlx-swift"
        ),
        LicenseEntry(
            name: "Runestone",
            license: "MIT",
            authors: "Simon Støvring",
            url: "https://github.com/simonbs/Runestone"
        ),
        LicenseEntry(
            name: "swift-collections",
            license: "Apache-2.0",
            authors: "Apple Inc.",
            url: "https://github.com/apple/swift-collections"
        ),
        LicenseEntry(
            name: "swift-crypto",
            license: "Apache-2.0",
            authors: "Apple Inc.",
            url: "https://github.com/apple/swift-crypto"
        ),
        LicenseEntry(
            name: "TreeSitter (and language grammars)",
            license: "MIT",
            authors: "Max Brunsfeld and contributors",
            url: "https://github.com/tree-sitter/tree-sitter"
        ),
        LicenseEntry(
            name: "VibeVoice / Whisper",
            license: "MIT",
            authors: "OpenAI Whisper contributors",
            url: "https://github.com/openai/whisper"
        ),
    ]
}

struct LicenseEntry {
    let name: String
    let license: String
    let authors: String
    let url: String
}

private struct LicenseRow: View {
    let entry: LicenseEntry

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            HStack(spacing: WTheme.Spacing.sm) {
                Text(entry.name)
                    .font(.wotannScaled(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(WTheme.Colors.textPrimary)
                Spacer()
                Text(entry.license)
                    .font(.wotannScaled(size: 11, weight: .semibold, design: .monospaced))
                    .padding(.horizontal, WTheme.Spacing.sm)
                    .padding(.vertical, 4)
                    .background(WTheme.Colors.primary.opacity(0.15))
                    .foregroundStyle(WTheme.Colors.primary)
                    .clipShape(Capsule())
            }
            Text(entry.authors)
                .font(.wotannScaled(size: 12, weight: .regular, design: .rounded))
                .foregroundStyle(WTheme.Colors.textSecondary)
            Link(entry.url, destination: URL(string: entry.url)!)
                .font(.wotannScaled(size: 12, weight: .regular, design: .monospaced))
                .foregroundStyle(WTheme.Colors.primary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(WTheme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: WTheme.Radius.lg, style: .continuous)
                .stroke(WTheme.Colors.border, lineWidth: WTheme.BorderWidth.hairline)
        )
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(entry.name), \(entry.license) license, by \(entry.authors)")
    }
}

#Preview {
    NavigationStack {
        OpenSourceLicensesView()
    }
    .preferredColorScheme(.dark)
}

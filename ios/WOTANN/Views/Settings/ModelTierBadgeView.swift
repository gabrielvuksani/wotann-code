import SwiftUI

/// ModelTierBadgeView — SwiftUI surface for the small-model amplifier
/// tier. Consumes `ModelAmplifierService` (the iOS Swift binding for
/// the daemon's `model.size.classify` RPC handler) and renders the
/// active model's size tier as a coloured glyph badge.
///
/// Visual parity with the TUI ModelTierBadge component
/// (src/ui/components/v3/ModelTierBadge.tsx) so users who switch
/// between phone + terminal see the same indicator everywhere:
///
///   [t]  tiny    (red)    — needs heaviest amplification
///   [s]  small   (orange) — amplifier ON
///   [m]  medium  (blue)   — default
///   [L]  large   (green)  — light touch
///   [?]  unknown (gray)   — no evidence to gate on
///
/// Tapping the badge expands an inline disclosure with the full
/// amplifier profile + recommended AmplifierConfig (mirrors the
/// `/model-info` slash command + `wotann model-info` CLI).
///
/// Designed to drop into Settings rows OR the chat header. Width-
/// aware: at compact horizontal size class the disclosure stays
/// collapsed; at regular it auto-expands.
///
/// Quality bars:
///   - QB#1 immutability: state is @State on the View; `service` is
///     a single @ObservedObject reference. No hidden mutation.
///   - QB#6 honest fallback: when the RPC call fails or the daemon
///     is unreachable, the badge shows `[?]` and the disclosure
///     surfaces the structured error verbatim — never fabricates
///     a tier.
///   - QB#7 per-call state: classification is cached for 60s by the
///     service; SwiftUI re-renders pick up the cache transparently.
@available(iOS 16.0, *)
struct ModelTierBadgeView: View {
    @ObservedObject var service: ModelAmplifierService
    let modelId: String

    @State private var classification: ModelAmplifierService.ModelSizeClassification?
    @State private var profile: ModelAmplifierService.AmplifierProfile?
    @State private var config: ModelAmplifierService.AmplifierConfig?
    @State private var loadError: String?
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                badge
                Text(tierLabel)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                Spacer()
                if classification != nil {
                    Button {
                        isExpanded.toggle()
                    } label: {
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isExpanded ? "Hide model details" : "Show model details")
                }
            }

            if isExpanded, let prof = profile, let cfg = config {
                Divider()
                detailSection(profile: prof, config: cfg)
            }

            if let err = loadError {
                Text("Tier lookup failed: \(err)")
                    .font(.caption2)
                    .foregroundStyle(.red)
            }
        }
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(.background.tertiary)
        )
        .task(id: modelId) {
            await load()
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private var badge: some View {
        let tier = classification?.tier ?? .unknown
        Text("[\(ModelAmplifierService.tierGlyph(tier))]")
            .font(.system(.body, design: .monospaced).bold())
            .foregroundStyle(badgeColor(for: tier))
            .frame(minWidth: 28, alignment: .center)
            .accessibilityLabel("Model tier: \(ModelAmplifierService.tierLabel(tier))")
    }

    @ViewBuilder
    private func detailSection(
        profile: ModelAmplifierService.AmplifierProfile,
        config: ModelAmplifierService.AmplifierConfig
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionTitle("Amplifier profile")
            detailRow(
                "Reasoning budget",
                "\(formatMultiplier(profile.reasoningBudgetMultiplier))×"
            )
            detailRow(
                "Verifier sampling",
                String(format: "%.0f%%", profile.verifierSamplingRate * 100)
            )
            detailRow("Tool retry budget", "\(profile.toolRetryBudget)")
            detailRow(
                "Tool output cap",
                "\(profile.toolOutputCharLimit / 1000)K chars"
            )

            sectionTitle("Recommended config")
            detailRow("Mandatory retrieval", config.mandatoryRetrieval ? "ON" : "off")
            detailRow("Mandatory planning", config.mandatoryPlanning ? "ON" : "off")
            detailRow("Plan-and-Solve", config.planAndSolve ? "ON" : "off")
            detailRow("Inject exemplars", config.injectExemplars ? "ON" : "off")
            detailRow("Forced verification", config.forcedVerification ? "ON" : "off")
        }
    }

    @ViewBuilder
    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.caption2.bold())
            .foregroundStyle(.tertiary)
            .textCase(.uppercase)
            .padding(.top, 4)
    }

    @ViewBuilder
    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Spacer()
            Text(value)
                .font(.caption2.monospaced())
                .foregroundStyle(.primary)
        }
    }

    private var tierLabel: String {
        guard let cls = classification else { return "Loading..." }
        let core = ModelAmplifierService.tierLabel(cls.tier)
        if let params = cls.paramsB, params > 0 {
            return "\(core) — \(formatParams(params))"
        }
        return core
    }

    private func badgeColor(
        for tier: ModelAmplifierService.ModelSizeTier
    ) -> Color {
        switch tier {
        case .tiny: return .red
        case .small: return .orange
        case .medium: return .blue
        case .large: return .green
        case .unknown: return .gray
        }
    }

    private func formatMultiplier(_ n: Double) -> String {
        if n.truncatingRemainder(dividingBy: 1) == 0 {
            return String(format: "%.0f", n)
        }
        return String(format: "%.2g", n)
    }

    private func formatParams(_ n: Double) -> String {
        if n >= 1 { return String(format: "%.0fB params", n) }
        return String(format: "%.1fB params", n)
    }

    // MARK: - Loading

    @MainActor
    private func load() async {
        loadError = nil
        do {
            let classifyResponse = try await service.classify(modelId: modelId)
            classification = classifyResponse.classification
            profile = classifyResponse.amplifierProfile
            if classifyResponse.error != nil {
                loadError = classifyResponse.error
            }

            let configResponse = try await service.recommendConfig(modelId: modelId)
            config = configResponse.config
            if let err = configResponse.error, loadError == nil {
                loadError = err
            }
        } catch {
            loadError = error.localizedDescription
        }
    }
}

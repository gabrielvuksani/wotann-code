import SwiftUI

// MARK: - VerifierBadgeView
//
// iOS counterpart to the desktop `VerifierPanel.tsx` (round-63 turn-9).
// Surfaces the verifier engine state through the same three RPC methods:
//   - verifier.enabled    -> ON/OFF pill
//   - verifier.lastVerdict -> color-coded most-recent verdict badge
//   - verifier.history    -> scrollable list of recent verdicts (LazyVStack)
//
// CONTRACT PARITY — this view matches the desktop panel one-to-one:
//   * pass          -> green badge with "PASS" label
//   * needs-revision -> amber/yellow badge with "REVISE" label
//   * rejected      -> red badge with "REJECTED" label
//   * bypassed      -> appended "(bypassed)" suffix on the row
//   * empty state   -> "No verdicts yet — run a query"
//   * error state   -> verbatim RPC error + Retry button
//   * disabled      -> hint to enable via WOTANN_VERIFIER=1 / --verify
//
// QUALITY BARS
// - QB#3 honest stub: errors surface verbatim; we never paint a fake
//   "PASS" when the daemon couldn't be reached.
// - QB#7 per-mount state: every instance owns its own ViewModel via
//   `@State`; no module-globals.
// - QB#10 fail loud: errors are not swallowed.
// - QB#13 N/A: iOS, no NODE_ENV.

struct VerifierBadgeView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var viewModel = VerifierBadgeViewModel()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                headerRow

                if let error = viewModel.errorMessage {
                    errorBanner(error)
                }

                if viewModel.enabled == false && viewModel.errorMessage == nil {
                    disabledHint
                }

                if let last = viewModel.lastVerdict, viewModel.enabled == true {
                    mostRecentSection(last)
                }

                if viewModel.enabled == true && !viewModel.history.isEmpty {
                    historySection
                }

                if viewModel.enabled == true
                    && viewModel.lastVerdict == nil
                    && viewModel.history.isEmpty
                    && viewModel.errorMessage == nil {
                    emptyState
                }

                if viewModel.isLoading && viewModel.enabled == nil {
                    loadingState
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Verifier")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await viewModel.refresh() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh verifier state")
                .disabled(viewModel.isLoading)
            }
        }
        .task {
            viewModel.configure(rpcClient: connectionManager.rpcClient)
            await viewModel.refresh()
        }
        .refreshable {
            await viewModel.refresh()
        }
    }

    // MARK: - Sections

    private var headerRow: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            Image(systemName: "checkmark.shield")
                .font(.title3)
                .foregroundColor(WTheme.Colors.primary)
            Text("Verifier engine")
                .font(WTheme.Typography.headline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Spacer()
            statusPill
        }
    }

    private var statusPill: some View {
        let isOn = viewModel.enabled == true
        let isLoading = viewModel.enabled == nil && viewModel.isLoading
        let label: String = {
            if isLoading { return "…" }
            return isOn ? "ON" : "OFF"
        }()
        let bg: Color = isOn
            ? WTheme.Colors.success.opacity(0.15)
            : WTheme.Colors.textTertiary.opacity(0.15)
        let fg: Color = isOn
            ? WTheme.Colors.success
            : WTheme.Colors.textSecondary

        return Text(label)
            .font(.system(size: 11, weight: .semibold, design: .rounded))
            .padding(.horizontal, WTheme.Spacing.sm)
            .padding(.vertical, WTheme.Spacing.xxs)
            .background(bg)
            .foregroundColor(fg)
            .clipShape(Capsule())
            .accessibilityLabel("Verifier is \(isOn ? "on" : "off")")
    }

    private func errorBanner(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            HStack(spacing: WTheme.Spacing.xs) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundColor(WTheme.Colors.error)
                Text("Verifier RPC unavailable")
                    .font(WTheme.Typography.subheadline.weight(.semibold))
                    .foregroundColor(WTheme.Colors.error)
            }
            Text(message)
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textSecondary)
                .textSelection(.enabled)
            Button {
                Task { await viewModel.refresh() }
            } label: {
                Label("Retry", systemImage: "arrow.clockwise")
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(WTheme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WTheme.Colors.error.opacity(0.10))
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    private var disabledHint: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("Verifier engine is disabled.")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text("Run with --verify or set WOTANN_VERIFIER=1.")
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textSecondary)
                .monospaced()
        }
        .padding(WTheme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    private func mostRecentSection(_ verdict: AggregateVerdict) -> some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("MOST RECENT VERDICT")
                .font(.system(size: 10, weight: .semibold, design: .rounded))
                .tracking(0.6)
                .foregroundColor(WTheme.Colors.textTertiary)
            VerdictBadge(verdict: verdict, compact: false)
        }
    }

    private var historySection: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("HISTORY (\(viewModel.history.count))")
                .font(.system(size: 10, weight: .semibold, design: .rounded))
                .tracking(0.6)
                .foregroundColor(WTheme.Colors.textTertiary)

            // Daemon returns the ring buffer oldest-first; users care
            // about newest-first. Reversing at the rendering boundary
            // keeps the model property aligned with the wire shape.
            // `Array(...reversed())` widens to a concrete `[T]` so the
            // SwiftUI `ForEach(_ data:)` Identifiable overload picks
            // up cleanly without inference fights.
            LazyVStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
                ForEach(Array(viewModel.history.reversed())) { verdict in
                    VerdictBadge(verdict: verdict, compact: true)
                }
            }
        }
    }

    private var emptyState: some View {
        Text("No verdicts yet — run a query.")
            .font(WTheme.Typography.subheadline)
            .foregroundColor(WTheme.Colors.textSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(WTheme.Spacing.md)
            .background(WTheme.Colors.surfaceAlt)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    private var loadingState: some View {
        HStack(spacing: WTheme.Spacing.sm) {
            ProgressView()
            Text("Loading verifier state…")
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - VerdictBadge

/// A single color-coded row that mirrors the desktop `VerdictBadge`
/// React component. Compact mode is used in the scrolling history
/// list; full mode is used for the most-recent featured row.
private struct VerdictBadge: View {
    let verdict: AggregateVerdict
    let compact: Bool

    var body: some View {
        HStack(alignment: .center, spacing: WTheme.Spacing.sm) {
            Text(verdict.verdict.label)
                .font(.system(size: compact ? 10 : 11, weight: .semibold, design: .rounded))
                .foregroundColor(badgeForeground)
                .frame(minWidth: 60, alignment: .leading)

            Text(detailLine)
                .font(.system(size: compact ? 10 : 11, weight: .regular, design: .monospaced))
                .foregroundColor(WTheme.Colors.textSecondary)
                .lineLimit(compact ? 1 : 2)
                .truncationMode(.tail)

            Spacer(minLength: 0)

            if verdict.bypassed {
                Text("bypassed")
                    .font(.system(size: 9, weight: .medium))
                    .foregroundColor(WTheme.Colors.textTertiary)
                    .padding(.horizontal, WTheme.Spacing.xs)
                    .padding(.vertical, 1)
                    .overlay(
                        Capsule()
                            .stroke(WTheme.Colors.textTertiary.opacity(0.4), lineWidth: 0.5)
                    )
            }
        }
        .padding(.horizontal, compact ? WTheme.Spacing.sm : WTheme.Spacing.md)
        .padding(.vertical, compact ? WTheme.Spacing.xs : WTheme.Spacing.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(badgeBackground)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityDescription)
    }

    // MARK: Style mapping (mirrors VERDICT_STYLES on desktop)

    private var badgeForeground: Color {
        switch verdict.verdict {
        case .pass:          return WTheme.Colors.success
        case .needsRevision: return WTheme.Colors.warning
        case .rejected:      return WTheme.Colors.error
        }
    }

    private var badgeBackground: Color {
        switch verdict.verdict {
        case .pass:          return WTheme.Colors.success.opacity(0.15)
        case .needsRevision: return WTheme.Colors.warning.opacity(0.15)
        case .rejected:      return WTheme.Colors.error.opacity(0.15)
        }
    }

    /// "score 0.92 · 3 strategies · 1240ms" — same fields as the
    /// desktop badge so eyeball-comparing is straightforward.
    private var detailLine: String {
        let scoreString = String(format: "%.2f", verdict.score)
        let strategiesWord = verdict.perStrategy.count == 1 ? "strategy" : "strategies"
        return "score \(scoreString) · \(verdict.perStrategy.count) \(strategiesWord) · \(verdict.totalDurationMs)ms"
    }

    private var accessibilityDescription: String {
        let bypassedSuffix = verdict.bypassed ? " (bypassed)" : ""
        return "\(verdict.verdict.label) verdict, \(detailLine)\(bypassedSuffix)"
    }
}

#if DEBUG
#Preview("Loaded — pass") {
    NavigationStack {
        VerifierBadgeView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif

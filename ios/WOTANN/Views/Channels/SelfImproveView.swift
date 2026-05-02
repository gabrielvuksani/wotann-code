import SwiftUI

// MARK: - SelfImproveView (cross-surface parity)
//
// Task 2: matches the Desktop SelfImprovePanel.tsx surface. One button
// triggers the daemon's `self.improve` RPC; per-call state lives in
// `@State` (QB#7) so multiple devices can run in parallel without
// stepping on each other.
//
// Honest stub (QB#3): if the RPC isn't registered the daemon error
// surfaces verbatim — we never paint fake success. The recent runs
// list keeps a session-local trail with status badges.

@available(iOS 17.0, *)
struct SelfImproveView: View {
    @EnvironmentObject var connectionManager: ConnectionManager

    @State private var runs: [RunEntry] = []
    @State private var busy: Bool = false
    @State private var errorMessage: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Run the harness's autonomous improvement loop on this session. Each invocation reviews recent runs, identifies one concrete improvement, and applies it.")
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)

                if let errorMessage {
                    Text(errorMessage)
                        .font(.callout)
                        .foregroundColor(WTheme.Colors.warning)
                        .padding(WTheme.Spacing.sm)
                        .background(WTheme.Colors.warning.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                }

                triggerCard
                runsCard
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Self-Improve")
        .navigationBarTitleDisplayMode(.inline)
        .background(WTheme.Colors.background)
    }

    // MARK: - Subviews

    private var triggerCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("Trigger")
                .font(.subheadline.bold())
                .foregroundColor(WTheme.Colors.textPrimary)

            Button(action: { Task { await trigger() } }) {
                HStack {
                    if busy {
                        ProgressView()
                            .progressViewStyle(.circular)
                            .controlSize(.small)
                    }
                    Text(busy ? "Running self-improve…" : "Run self-improve")
                        .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            }
            .buttonStyle(.borderedProminent)
            .tint(WTheme.Colors.primary)
            .disabled(busy || !connectionManager.isPaired)
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private var runsCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("Recent runs (\(runs.count))")
                .font(.subheadline.bold())
                .foregroundColor(WTheme.Colors.textPrimary)
            if runs.isEmpty {
                Text("No invocations this session yet.")
                    .font(.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
            } else {
                ForEach(runs) { run in
                    RunRow(run: run)
                }
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    // MARK: - Actions

    private func trigger() async {
        guard connectionManager.isPaired else {
            errorMessage = "Pair with the daemon first."
            return
        }
        busy = true
        errorMessage = nil
        let id = UUID()
        let pending = RunEntry(
            id: id,
            timestamp: Date(),
            status: .running,
            summary: "running…"
        )
        runs.insert(pending, at: 0)
        defer { busy = false }
        do {
            let outcome = try await connectionManager.rpcClient.runSelfImprove()
            updateRun(id: id, status: .succeeded, summary: outcome.summary.isEmpty
                ? "completed — \(outcome.applied) improvement(s)"
                : outcome.summary)
            HapticService.shared.trigger(.taskComplete)
        } catch let error as RPCError {
            let isStub = error.message.lowercased().contains("method not found")
                || error.message.lowercased().contains("unknown method")
            updateRun(
                id: id,
                status: isStub ? .stub : .failed,
                summary: isStub
                    ? "RPC not available — run from CLI: `wotann self improve`"
                    : error.message
            )
            errorMessage = error.message
            HapticService.shared.trigger(.error)
        } catch {
            updateRun(id: id, status: .failed, summary: error.localizedDescription)
            errorMessage = error.localizedDescription
            HapticService.shared.trigger(.error)
        }
    }

    private func updateRun(id: UUID, status: RunEntry.Status, summary: String) {
        guard let idx = runs.firstIndex(where: { $0.id == id }) else { return }
        runs[idx] = RunEntry(
            id: id,
            timestamp: runs[idx].timestamp,
            status: status,
            summary: summary
        )
    }
}

// MARK: - Models

private struct RunEntry: Identifiable, Equatable {
    enum Status: String { case running, succeeded, stub, failed }

    let id: UUID
    let timestamp: Date
    let status: Status
    let summary: String
}

// MARK: - Subviews

@available(iOS 17.0, *)
private struct RunRow: View {
    let run: RunEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(run.status.rawValue.uppercased())
                    .font(.caption2.bold())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(badgeColor.opacity(0.18))
                    .foregroundColor(badgeColor)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
                Spacer()
                Text(run.timestamp, style: .time)
                    .font(.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            Text(run.summary)
                .font(.callout)
                .foregroundColor(WTheme.Colors.textPrimary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(WTheme.Spacing.sm)
        .background(WTheme.Colors.background)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    private var badgeColor: Color {
        switch run.status {
        case .running: return WTheme.Colors.primary
        case .succeeded: return WTheme.Colors.success
        case .stub: return WTheme.Colors.warning
        case .failed: return .red
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview {
    NavigationStack {
        SelfImproveView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif

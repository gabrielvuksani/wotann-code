import SwiftUI

// MARK: - BuildView (cross-surface parity)
//
// V9 cross-surface gap (audit MEDIUM): Desktop has BuildPanel.tsx
// driving build.run / build.status / build.cancel; iOS already had
// the wrapper RPCClient.opsBuild but no SwiftUI surface, so phone
// users could never dispatch a `wotann build` run from the field.
//
// This view exposes the same prompt → variants → run flow:
//   - prompt textarea (multi-line)
//   - variants slider (1...5)
//   - Run / Cancel buttons
//   - Status pill driven by build.status polling
//   - Per-variant result list (id, status, summary, model)
//
// Honest stub (QB#3): if the daemon returns an error envelope,
// surface it; never paint fake success. Per-call state lives in
// `@State` (QB#7), no module-globals.

struct BuildView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var prompt: String = ""
    @State private var variants: Double = 2
    @State private var outcome: OpsBuildOutcome?
    @State private var running: Bool = false
    @State private var serverRunning: Bool = false
    @State private var errorMessage: String?
    @State private var statusPollTask: Task<Void, Never>?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: WTheme.Spacing.md) {
                Text("Dispatch a `wotann build` run on the desktop. The daemon executes the plan with your selected number of model variants and reports each variant's result back here.")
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

                statusBadge

                inputCard

                if let outcome {
                    resultsCard(outcome)
                }
            }
            .padding(WTheme.Spacing.md)
        }
        .navigationTitle("Build")
        .navigationBarTitleDisplayMode(.inline)
        .task { await refreshStatus() }
        .onDisappear { statusPollTask?.cancel() }
    }

    // MARK: - Subviews

    private var statusBadge: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(serverRunning || running ? WTheme.Colors.warning : WTheme.Colors.success)
                .frame(width: 8, height: 8)
            Text(serverRunning || running ? "Build running on daemon" : "Idle")
                .font(.caption)
                .foregroundColor(WTheme.Colors.textSecondary)
            Spacer()
            Button {
                Task { await refreshStatus() }
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.bordered)
        }
    }

    private var inputCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Prompt").font(.headline)
            TextField(
                "Describe the build (e.g. 'add a /healthz endpoint to the API')…",
                text: $prompt,
                axis: .vertical
            )
            .lineLimit(4...8)
            .textFieldStyle(.roundedBorder)

            HStack {
                Text("Variants")
                    .font(.subheadline.weight(.medium))
                Spacer()
                Text("\(Int(variants))")
                    .font(.subheadline.monospaced())
                    .foregroundColor(WTheme.Colors.primary)
            }
            // Slider snaps to integer 1...5 — daemon enforces the same range.
            Slider(value: $variants, in: 1...5, step: 1)
                .tint(WTheme.Colors.primary)

            HStack {
                Button {
                    Task { await runBuild() }
                } label: {
                    Label("Run Build", systemImage: "hammer.fill")
                }
                .buttonStyle(.borderedProminent)
                .disabled(
                    running ||
                    serverRunning ||
                    prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                )

                Button(role: .destructive) {
                    Task { await cancelBuild() }
                } label: {
                    Label("Cancel", systemImage: "xmark.circle")
                }
                .buttonStyle(.bordered)
                .disabled(!serverRunning && !running)
            }
            if running {
                HStack(spacing: 6) {
                    ProgressView()
                    Text("Daemon running build…")
                        .font(.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func resultsCard(_ outcome: OpsBuildOutcome) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(outcome.success ? "Build succeeded" : "Build finished with issues")
                    .font(.title3.weight(.semibold))
                    .foregroundColor(outcome.success ? WTheme.Colors.success : WTheme.Colors.warning)
                Spacer()
                Text("\(outcome.variants.count) variant\(outcome.variants.count == 1 ? "" : "s")")
                    .font(.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            if !outcome.prompt.isEmpty {
                Text(outcome.prompt)
                    .font(.callout)
                    .foregroundColor(WTheme.Colors.textSecondary)
                    .lineLimit(3)
            }
            Divider()
            ForEach(outcome.variants) { variant in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(variant.id)
                            .font(.caption.monospaced())
                            .foregroundColor(WTheme.Colors.primary)
                        Spacer()
                        Text(variant.status.uppercased())
                            .font(.caption2.weight(.semibold))
                            .foregroundColor(statusColor(variant.status))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(statusColor(variant.status).opacity(0.15))
                            .clipShape(Capsule())
                    }
                    Text("model: \(variant.model)")
                        .font(.caption2)
                        .foregroundColor(WTheme.Colors.textTertiary)
                    if !variant.summary.isEmpty {
                        Text(variant.summary)
                            .font(.callout)
                            .lineLimit(4)
                    }
                }
                .padding(WTheme.Spacing.sm)
                .background(WTheme.Colors.surfaceAlt)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    // MARK: - Helpers

    private func statusColor(_ status: String) -> Color {
        switch status.lowercased() {
        case "success": return WTheme.Colors.success
        case "failed", "error": return WTheme.Colors.error
        case "running": return WTheme.Colors.warning
        default: return WTheme.Colors.textSecondary
        }
    }

    // MARK: - Actions

    private func runBuild() async {
        guard connectionManager.isPaired else {
            errorMessage = "Pair with the daemon first."
            return
        }
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        running = true
        errorMessage = nil
        defer { running = false }
        do {
            // Daemon's build.run is synchronous (variants resolve in-flight).
            // We poll status separately so a parallel cancel from another
            // device flips serverRunning back even if our run is mid-flight.
            startStatusPoll()
            let result = try await connectionManager.rpcClient.opsBuild(
                prompt: trimmed,
                variants: Int(variants)
            )
            await MainActor.run { outcome = result }
            HapticService.shared.trigger(result.success ? .taskComplete : .approvalRequired)
        } catch {
            errorMessage = error.localizedDescription
            HapticService.shared.trigger(.error)
        }
        await refreshStatus()
    }

    private func cancelBuild() async {
        do {
            _ = try await connectionManager.rpcClient.buildCancel()
            await refreshStatus()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshStatus() async {
        guard connectionManager.isPaired else { return }
        do {
            let status = try await connectionManager.rpcClient.buildStatus()
            await MainActor.run { serverRunning = status }
        } catch {
            // Soft-fail — status is non-critical, errors already surface
            // when run/cancel are invoked.
        }
    }

    private func startStatusPoll() {
        statusPollTask?.cancel()
        statusPollTask = Task {
            // Poll every 2s while the foreground run is active. The
            // task self-cancels on view dismissal (.onDisappear).
            while !Task.isCancelled && running {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                if Task.isCancelled { break }
                await refreshStatus()
            }
        }
    }
}

#if DEBUG
#Preview {
    NavigationStack {
        BuildView()
            .environmentObject(ConnectionManager())
    }
    .preferredColorScheme(.dark)
}
#endif

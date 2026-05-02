import SwiftUI
import Observation

// MARK: - ArchitectView
//
// Cross-surface parity (Architect mode). Council's sibling sheet for
// the daemon's `architect` RPC — same surface as `runtime.query` but
// with an architect-mode system prompt prepended. Sends the user's
// prompt verbatim, awaits the synchronous string result, and renders
// it. No streaming subscription is needed because the daemon
// concatenates chunks server-side and returns the final result.
//
// QUALITY BARS
// - #6 (honest stubs): errors surface via `errorMessage`.
// - #7 (per-session state): @State view-model per instance.
struct ArchitectView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var viewModel = ArchitectViewModel()
    @State private var prompt: String = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                        composer
                        if !viewModel.response.isEmpty {
                            responseCard
                        }
                        if let error = viewModel.errorMessage {
                            errorCard(error)
                        }
                    }
                    .padding(WTheme.Spacing.lg)
                }
            }
            .navigationTitle("Architect")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                viewModel.configure(rpcClient: connectionManager.rpcClient)
            }
        }
    }

    // MARK: - Sections

    private var composer: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("System or component to design")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            TextEditor(text: $prompt)
                .font(WTheme.Typography.body)
                .frame(minHeight: 120)
                .padding(WTheme.Spacing.xs)
                .background(WTheme.Colors.surfaceAlt)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))

            Button(action: runArchitect) {
                HStack {
                    if viewModel.isRunning {
                        ProgressView().tint(.white)
                    }
                    Text(viewModel.isRunning ? "Designing..." : "Run Architect")
                        .font(WTheme.Typography.headline)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(WTheme.Colors.primary)
                .foregroundColor(.white)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
            }
            .disabled(
                prompt.trimmingCharacters(in: .whitespaces).isEmpty
                    || viewModel.isRunning
                    || !connectionManager.isConnected
            )
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private var responseCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            HStack {
                Text("Architecture")
                    .font(WTheme.Typography.subheadline)
                    .foregroundColor(WTheme.Colors.textPrimary)
                Spacer()
                Button {
                    UIPasteboard.general.string = viewModel.response
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "doc.on.doc")
                        Text("Copy")
                    }
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.primary)
                }
            }
            Text(viewModel.response)
                .font(WTheme.Typography.body)
                .foregroundColor(WTheme.Colors.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func errorCard(_ error: String) -> some View {
        HStack(alignment: .top, spacing: WTheme.Spacing.xs) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundColor(WTheme.Colors.error)
            Text(error)
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(WTheme.Spacing.sm)
        .background(WTheme.Colors.error.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }

    // MARK: - Actions

    private func runArchitect() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        Task { await viewModel.run(prompt: trimmed) }
    }
}

// MARK: - ViewModel

@MainActor
@Observable
final class ArchitectViewModel {
    private(set) var response: String = ""
    private(set) var isRunning: Bool = false
    var errorMessage: String?

    @ObservationIgnored
    private var rpcClient: RPCClient?

    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    func run(prompt: String) async {
        guard let rpcClient else { return }
        isRunning = true
        defer { isRunning = false }
        errorMessage = nil
        do {
            response = try await rpcClient.runArchitect(prompt: prompt)
            if response.isEmpty {
                // Honest stub: an empty result string is unusual. The
                // daemon's contract is `{ result, timestamp }` with a
                // non-empty result, so an empty string usually means
                // the runtime returned no chunks. Surface this so the
                // user knows nothing actually happened.
                errorMessage = "Architect returned no content. Check the desktop log."
            }
        } catch {
            errorMessage = "Architect request failed: \(error.localizedDescription)"
        }
    }
}

import SwiftUI
import Observation

// MARK: - ResearchSheet
//
// Cross-surface parity (chat slash-command). When the user types
// `/research <topic>` in the composer, ChatView pops this sheet to
// dispatch the daemon's `research` RPC and stream the result back as
// a regular assistant message. The daemon returns a single string
// (multi-line markdown), so this sheet just shows the result and
// offers an "Insert into chat" action — the heavy lifting is on the
// daemon, the iOS surface only renders.
//
// The sheet can also be opened directly from a "Research" button in
// the chat input toolbar — both entry-points funnel through here.
struct ResearchSheet: View {
    let initialTopic: String
    let onInsert: (String) -> Void

    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var viewModel = ResearchViewModel()
    @State private var topic: String
    @Environment(\.dismiss) private var dismiss

    init(initialTopic: String = "", onInsert: @escaping (String) -> Void) {
        self.initialTopic = initialTopic
        _topic = State(initialValue: initialTopic)
        self.onInsert = onInsert
    }

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                        topicField
                        runButton
                        if !viewModel.result.isEmpty {
                            resultCard
                        }
                        if let error = viewModel.errorMessage {
                            errorCard(error)
                        }
                    }
                    .padding(WTheme.Spacing.lg)
                }
            }
            .navigationTitle("Research")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                if !viewModel.result.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Insert") {
                            onInsert(viewModel.result)
                            dismiss()
                        }
                    }
                }
            }
            .task {
                viewModel.configure(rpcClient: connectionManager.rpcClient)
                if !initialTopic.isEmpty {
                    await viewModel.run(topic: initialTopic)
                }
            }
        }
    }

    // MARK: - Sections

    private var topicField: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("Topic")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            TextField("What should I research?", text: $topic, axis: .vertical)
                .textFieldStyle(.plain)
                .font(WTheme.Typography.body)
                .padding(WTheme.Spacing.sm)
                .background(WTheme.Colors.surfaceAlt)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
                .lineLimit(2...6)
        }
    }

    private var runButton: some View {
        Button {
            let trimmed = topic.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            Task { await viewModel.run(topic: trimmed) }
        } label: {
            HStack {
                if viewModel.isRunning {
                    ProgressView().tint(.white)
                }
                Text(viewModel.isRunning ? "Researching..." : "Run research")
                    .font(WTheme.Typography.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(WTheme.Colors.primary)
            .foregroundColor(.white)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
        }
        .disabled(
            topic.trimmingCharacters(in: .whitespaces).isEmpty
                || viewModel.isRunning
                || !connectionManager.isConnected
        )
    }

    private var resultCard: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("Result")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text(viewModel.result)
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
}

// MARK: - ViewModel

@MainActor
@Observable
final class ResearchViewModel {
    private(set) var result: String = ""
    private(set) var isRunning: Bool = false
    var errorMessage: String?

    @ObservationIgnored
    private var rpcClient: RPCClient?

    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    func run(topic: String) async {
        guard let rpcClient else { return }
        isRunning = true
        defer { isRunning = false }
        errorMessage = nil
        result = ""
        do {
            // The daemon's `research` handler returns a string directly
            // (kairos-rpc.ts maps it through `runtime.research`). We
            // surface the raw text — the desktop owns formatting.
            let text = try await rpcClient.research(topic: topic)
            if text.isEmpty {
                // Quality Bar #6 — surface honest stub when daemon
                // returns no text rather than silently showing an
                // empty result card.
                errorMessage = "Research returned no content. Check daemon logs."
            } else {
                result = text
            }
        } catch {
            errorMessage = "Research request failed: \(error.localizedDescription)"
        }
    }
}

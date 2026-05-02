import SwiftUI
import Observation

// MARK: - StuckSheet
//
// Cross-surface parity (panic button). When the user is stuck mid-
// conversation, this sheet calls the daemon's `route.classify` RPC
// with the recent conversation context (the last user prompt by
// default, optionally the rolling tail) and shows the routing
// classification + suggested unblock so the user can re-target the
// task.
//
// `route.classify` doesn't take a `stuck` param — the task spec
// clarified that there is no dedicated `stuck` RPC, so we reuse the
// classifier surface. The presentation here is what makes it feel
// like a panic button.
struct StuckSheet: View {
    let initialContext: String
    let onApplySuggestion: (String) -> Void

    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var viewModel = StuckViewModel()
    @State private var contextText: String
    @Environment(\.dismiss) private var dismiss

    init(initialContext: String, onApplySuggestion: @escaping (String) -> Void) {
        self.initialContext = initialContext
        _contextText = State(initialValue: initialContext)
        self.onApplySuggestion = onApplySuggestion
    }

    var body: some View {
        NavigationStack {
            ZStack {
                WTheme.Colors.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                        contextField
                        classifyButton
                        if let classification = viewModel.classification {
                            classificationCard(classification)
                            if let suggestion = classification.nextStep, !suggestion.isEmpty {
                                applyCard(suggestion)
                            }
                        }
                        if let error = viewModel.errorMessage {
                            errorCard(error)
                        }
                    }
                    .padding(WTheme.Spacing.lg)
                }
            }
            .navigationTitle("Stuck?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                viewModel.configure(rpcClient: connectionManager.rpcClient)
                if !initialContext.isEmpty {
                    await viewModel.classify(prompt: initialContext)
                }
            }
        }
    }

    // MARK: - Sections

    private var contextField: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            Text("What you tried")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            TextEditor(text: $contextText)
                .font(WTheme.Typography.body)
                .frame(minHeight: 120)
                .padding(WTheme.Spacing.xs)
                .background(WTheme.Colors.surfaceAlt)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
        }
    }

    private var classifyButton: some View {
        Button {
            let trimmed = contextText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            Task { await viewModel.classify(prompt: trimmed) }
        } label: {
            HStack {
                if viewModel.isRunning {
                    ProgressView().tint(.white)
                }
                Text(viewModel.isRunning ? "Classifying..." : "Get unstuck")
                    .font(WTheme.Typography.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(WTheme.Colors.warning)
            .foregroundColor(.white)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
        }
        .disabled(
            contextText.trimmingCharacters(in: .whitespaces).isEmpty
                || viewModel.isRunning
                || !connectionManager.isConnected
        )
    }

    private func classificationCard(_ classification: RouteClassification) -> some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            HStack {
                Text("Classification")
                    .font(WTheme.Typography.subheadline)
                    .foregroundColor(WTheme.Colors.textPrimary)
                Spacer()
                if let confidence = classification.confidence {
                    Text(String(format: "%.0f%%", confidence * 100))
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            }
            if let route = classification.route {
                HStack(spacing: WTheme.Spacing.xs) {
                    Image(systemName: "arrow.triangle.branch")
                        .foregroundColor(WTheme.Colors.primary)
                    Text(route)
                        .font(WTheme.Typography.body)
                        .foregroundColor(WTheme.Colors.textPrimary)
                }
            }
            if let reason = classification.reason {
                Text(reason)
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }

    private func applyCard(_ suggestion: String) -> some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            Text("Suggested next step")
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
            Text(suggestion)
                .font(WTheme.Typography.body)
                .foregroundColor(WTheme.Colors.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            Button {
                onApplySuggestion(suggestion)
                dismiss()
            } label: {
                HStack {
                    Image(systemName: "arrow.up.circle.fill")
                    Text("Insert into chat")
                }
                .font(WTheme.Typography.subheadline)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(WTheme.Colors.primary)
                .foregroundColor(.white)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
            }
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.success.opacity(0.05))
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

// MARK: - Models

struct RouteClassification: Equatable, Hashable {
    let route: String?
    let confidence: Double?
    let reason: String?
    let nextStep: String?

    init(_ object: [String: RPCValue]) {
        // Daemon shape is loose because `runtime.classifyAndRoute` is a
        // typed object on the desktop side but flattens into RPC values
        // here. Accept several common keys so we don't break on shape
        // drift.
        self.route = object["route"]?.stringValue
            ?? object["category"]?.stringValue
            ?? object["target"]?.stringValue
        if let d = object["confidence"]?.doubleValue {
            self.confidence = d
        } else if let i = object["confidence"]?.intValue {
            self.confidence = Double(i)
        } else {
            self.confidence = nil
        }
        self.reason = object["reason"]?.stringValue
            ?? object["explanation"]?.stringValue
        self.nextStep = object["nextStep"]?.stringValue
            ?? object["suggestion"]?.stringValue
            ?? object["unblock"]?.stringValue
    }
}

// MARK: - ViewModel

@MainActor
@Observable
final class StuckViewModel {
    private(set) var classification: RouteClassification?
    private(set) var isRunning: Bool = false
    var errorMessage: String?

    @ObservationIgnored
    private var rpcClient: RPCClient?

    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    func classify(prompt: String) async {
        guard let rpcClient else { return }
        isRunning = true
        defer { isRunning = false }
        errorMessage = nil
        classification = nil
        do {
            let envelope = try await rpcClient.classifyRoute(prompt: prompt)
            // The daemon may emit `{ error: "..." }` instead of throwing
            // when the runtime is uninitialised — surface that as an
            // error rather than silently rendering empty values.
            if let err = envelope["error"]?.stringValue {
                errorMessage = err
                return
            }
            classification = RouteClassification(envelope)
        } catch {
            errorMessage = "Classify failed: \(error.localizedDescription)"
        }
    }
}

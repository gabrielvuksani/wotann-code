import SwiftUI

// MARK: - PipelinesView (Round 9 wave 9)
//
// iOS surface for the daemon's build/deploy/offload/sop/agentless RPCs.
// Previously phone users had no path to any of these — desktop had
// dedicated panels for two months while iOS could only run recipes
// (Round 9 wave 7). One unified screen with five collapsible sections,
// each section invokes the matching daemon RPC and renders its
// outcome inline. Live progress streaming is a follow-up; v1 shows
// run-then-render to match the daemon's request/response shape.

struct PipelinesView: View {
    @EnvironmentObject var connectionManager: ConnectionManager

    var body: some View {
        Group {
            if !connectionManager.isPaired {
                DaemonOfflineView()
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: WTheme.Spacing.lg) {
                        BuildSection()
                        DeploySection()
                        OffloadSection()
                        SopSection()
                        AgentlessSection()
                    }
                    .padding(WTheme.Spacing.md)
                }
            }
        }
        .navigationTitle("Pipelines")
        .navigationBarTitleDisplayMode(.large)
    }
}

// MARK: - Build

private struct BuildSection: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var prompt = ""
    @State private var variants: Double = 1
    @State private var isRunning = false
    @State private var lastOutcome: OpsBuildOutcome?
    @State private var errorMessage: String?

    var body: some View {
        SectionCard(title: "Build", subtitle: "wotann build — variant generation") {
            TextField(
                "Describe the project to build…",
                text: $prompt,
                axis: .vertical
            )
            .textFieldStyle(.roundedBorder)
            .lineLimit(2...5)

            HStack {
                Text("Variants: \(Int(variants))")
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
                Slider(value: $variants, in: 1...5, step: 1)
            }

            Button {
                run()
            } label: {
                if isRunning {
                    HStack { ProgressView().scaleEffect(0.7); Text("Building…") }
                } else {
                    Label("Run build", systemImage: "hammer.fill")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(isRunning || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            errorAndOutcome(error: errorMessage, outcome: lastOutcome.map { describe($0) })
        }
    }

    private func run() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isRunning = true
        errorMessage = nil
        Task {
            do {
                let outcome = try await connectionManager.rpcClient.opsBuild(
                    prompt: trimmed,
                    variants: Int(variants)
                )
                await MainActor.run {
                    lastOutcome = outcome
                    isRunning = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isRunning = false
                }
            }
        }
    }

    private func describe(_ outcome: OpsBuildOutcome) -> String {
        let header = outcome.success ? "✓ Build succeeded" : "✗ Build failed"
        let body = outcome.variants
            .map { "  • \($0.id) [\($0.model)]: \($0.summary)" }
            .joined(separator: "\n")
        return body.isEmpty ? header : "\(header)\n\(body)"
    }
}

// MARK: - Deploy

private struct DeploySection: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var targets: [OpsDeployTarget] = []
    @State private var selectedTarget: String = ""
    @State private var env: String = "production"
    @State private var isRunning = false
    @State private var lastOutcome: OpsDeployOutcome?
    @State private var errorMessage: String?

    var body: some View {
        SectionCard(title: "Deploy", subtitle: "wotann deploy — push to a target") {
            if targets.isEmpty {
                Button("Load targets") { loadTargets() }
            } else {
                Picker("Target", selection: $selectedTarget) {
                    ForEach(targets) { t in
                        Text("\(t.name) (\(t.kind))").tag(t.id)
                    }
                }
                .pickerStyle(.menu)

                TextField("Environment", text: $env)
                    .textFieldStyle(.roundedBorder)

                Button {
                    run()
                } label: {
                    if isRunning {
                        HStack { ProgressView().scaleEffect(0.7); Text("Deploying…") }
                    } else {
                        Label("Run deploy", systemImage: "arrow.up.circle.fill")
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isRunning || selectedTarget.isEmpty)
            }
            errorAndOutcome(
                error: errorMessage,
                outcome: lastOutcome.map { "\($0.success ? "✓" : "✗") \($0.target) (\($0.env))\n\($0.log)" }
            )
        }
        .onAppear { if targets.isEmpty { loadTargets() } }
    }

    private func loadTargets() {
        Task {
            do {
                let result = try await connectionManager.rpcClient.opsDeployTargets()
                await MainActor.run {
                    targets = result
                    if let first = result.first { selectedTarget = first.id }
                }
            } catch {
                await MainActor.run { errorMessage = error.localizedDescription }
            }
        }
    }

    private func run() {
        guard !selectedTarget.isEmpty else { return }
        isRunning = true
        errorMessage = nil
        Task {
            do {
                let outcome = try await connectionManager.rpcClient.opsDeployRun(
                    target: selectedTarget, env: env
                )
                await MainActor.run {
                    lastOutcome = outcome
                    isRunning = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isRunning = false
                }
            }
        }
    }
}

// MARK: - Offload

private struct OffloadSection: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var providers: [OpsOffloadProvider] = []
    @State private var selectedProvider: String = ""
    @State private var task = ""
    @State private var isRunning = false
    @State private var lastOutcome: OpsOffloadOutcome?
    @State private var errorMessage: String?

    var body: some View {
        SectionCard(title: "Offload", subtitle: "wotann offload — cloud session") {
            if providers.isEmpty {
                Button("Load providers") { loadProviders() }
            } else {
                Picker("Provider", selection: $selectedProvider) {
                    ForEach(providers) { p in
                        Text(p.available ? p.name : "\(p.name) (not configured)").tag(p.id)
                    }
                }
                .pickerStyle(.menu)
                TextField("Task description…", text: $task, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(2...5)

                Button {
                    run()
                } label: {
                    if isRunning {
                        HStack { ProgressView().scaleEffect(0.7); Text("Running…") }
                    } else {
                        Label("Run offload", systemImage: "cloud.fill")
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isRunning || selectedProvider.isEmpty || task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            errorAndOutcome(
                error: errorMessage,
                outcome: lastOutcome.map { describe($0) }
            )
        }
        .onAppear { if providers.isEmpty { loadProviders() } }
    }

    private func loadProviders() {
        Task {
            do {
                let result = try await connectionManager.rpcClient.opsOffloadProviders()
                await MainActor.run {
                    providers = result
                    if let first = result.first(where: { $0.available }) ?? result.first {
                        selectedProvider = first.id
                    }
                }
            } catch {
                await MainActor.run { errorMessage = error.localizedDescription }
            }
        }
    }

    private func run() {
        let trimmed = task.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !selectedProvider.isEmpty else { return }
        isRunning = true
        errorMessage = nil
        Task {
            do {
                let outcome = try await connectionManager.rpcClient.opsOffloadRun(
                    provider: selectedProvider, task: trimmed
                )
                await MainActor.run {
                    lastOutcome = outcome
                    isRunning = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isRunning = false
                }
            }
        }
    }

    private func describe(_ outcome: OpsOffloadOutcome) -> String {
        var lines = ["\(outcome.success ? "✓" : "✗") \(outcome.provider)"]
        if let cost = outcome.costUsd {
            lines.append(String(format: "Cost: $%.4f", cost))
        }
        if !outcome.output.isEmpty {
            lines.append("---")
            lines.append(outcome.output)
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - SOP

private struct SopSection: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var sops: [OpsSopSummary] = []
    @State private var selectedSop: String = ""
    @State private var idea = ""
    @State private var isRunning = false
    @State private var lastOutcome: OpsSopOutcome?
    @State private var errorMessage: String?

    var body: some View {
        SectionCard(title: "SOP", subtitle: "MetaGPT-style PRD → Design → Code → QA") {
            if sops.isEmpty {
                Button("Load SOPs") { loadSops() }
            } else {
                Picker("SOP", selection: $selectedSop) {
                    ForEach(sops) { s in
                        Text(s.name).tag(s.name)
                    }
                }
                .pickerStyle(.menu)
                if let chosen = sops.first(where: { $0.name == selectedSop }) {
                    Text(chosen.description)
                        .font(WTheme.Typography.caption)
                        .foregroundColor(WTheme.Colors.textSecondary)
                }
                TextField("Project idea…", text: $idea, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(2...5)

                Button {
                    run()
                } label: {
                    if isRunning {
                        HStack { ProgressView().scaleEffect(0.7); Text("Running…") }
                    } else {
                        Label("Run SOP", systemImage: "list.bullet.rectangle")
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isRunning || selectedSop.isEmpty || idea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            errorAndOutcome(
                error: errorMessage,
                outcome: lastOutcome.map { describe($0) }
            )
        }
        .onAppear { if sops.isEmpty { loadSops() } }
    }

    private func loadSops() {
        Task {
            do {
                let result = try await connectionManager.rpcClient.opsSopList()
                await MainActor.run {
                    sops = result
                    if let first = result.first { selectedSop = first.name }
                }
            } catch {
                await MainActor.run { errorMessage = error.localizedDescription }
            }
        }
    }

    private func run() {
        let trimmed = idea.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !selectedSop.isEmpty else { return }
        isRunning = true
        errorMessage = nil
        Task {
            do {
                let outcome = try await connectionManager.rpcClient.opsSopRun(
                    name: selectedSop, idea: trimmed, stages: nil
                )
                await MainActor.run {
                    lastOutcome = outcome
                    isRunning = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isRunning = false
                }
            }
        }
    }

    private func describe(_ outcome: OpsSopOutcome) -> String {
        var lines = ["\(outcome.success ? "✓" : "✗") \(outcome.name)"]
        if !outcome.emitted.isEmpty {
            lines.append("Emitted: \(outcome.emitted.joined(separator: ", "))")
        }
        if !outcome.log.isEmpty {
            lines.append("---")
            lines.append(outcome.log)
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - Agentless

private struct AgentlessSection: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var prompt = ""
    @State private var isRunning = false
    @State private var lastOutcome: OpsAgentlessOutcome?
    @State private var errorMessage: String?

    var body: some View {
        SectionCard(title: "Agentless", subtitle: "wotann agentless — minimal-diff edit") {
            TextField(
                "Describe the change…",
                text: $prompt,
                axis: .vertical
            )
            .textFieldStyle(.roundedBorder)
            .lineLimit(2...5)

            Button {
                run()
            } label: {
                if isRunning {
                    HStack { ProgressView().scaleEffect(0.7); Text("Editing…") }
                } else {
                    Label("Run agentless", systemImage: "doc.badge.gearshape.fill")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(isRunning || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            errorAndOutcome(
                error: errorMessage,
                outcome: lastOutcome.map { "\($0.success ? "✓" : "✗") agentless\n\($0.output)" }
            )
        }
    }

    private func run() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isRunning = true
        errorMessage = nil
        Task {
            do {
                let outcome = try await connectionManager.rpcClient.opsAgentlessRun(prompt: trimmed)
                await MainActor.run {
                    lastOutcome = outcome
                    isRunning = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isRunning = false
                }
            }
        }
    }
}

// MARK: - Shared chrome

private struct SectionCard<Content: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(WTheme.Typography.title3)
                    .foregroundColor(WTheme.Colors.textPrimary)
                Text(subtitle)
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.textSecondary)
            }
            content()
        }
        .padding(WTheme.Spacing.md)
        .background(WTheme.Colors.surface)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
    }
}

@ViewBuilder
private func errorAndOutcome(error: String?, outcome: String?) -> some View {
    if let error {
        Text(error)
            .font(.caption)
            .foregroundColor(WTheme.Colors.warning)
    }
    if let outcome {
        ScrollView(.vertical) {
            Text(outcome)
                .font(.system(size: 11, weight: .regular, design: .monospaced))
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .padding(WTheme.Spacing.sm)
        }
        .frame(maxHeight: 220)
        .background(WTheme.Colors.surfaceAlt)
        .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.sm))
    }
}

#Preview {
    NavigationStack { PipelinesView() }
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.dark)
}

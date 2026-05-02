import SwiftUI

// MARK: - MemoryBrowserView

/// Browse, search, and manage WOTANN's persistent memory entries.
///
/// Round 9 fix for cross-surface CRIT #4: previously this view was
/// read-only via `memory.search`. The daemon's memory.add /
/// memory.update / memory.delete RPCs had ZERO iOS callers — phone-
/// based memory editing was impossible. The toolbar "+" button now
/// opens an Add sheet, and each row has Edit / Delete swipe actions
/// wired to RPCClient.memoryAdd/Update/Delete.
struct MemoryBrowserView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var searchQuery = ""
    @State private var memories: [MemoryResult] = []
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var showAddSheet = false
    @State private var editingMemory: MemoryResult?
    @State private var actionError: String?
    /// Cross-surface parity: nightly extract progress state.
    @State private var isDreaming = false
    @State private var dreamCompleted = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // Search bar
                HStack(spacing: WTheme.Spacing.sm) {
                    Image(systemName: "magnifyingglass")
                        .foregroundColor(WTheme.Colors.textTertiary)
                    TextField("Search memories...", text: $searchQuery)
                        .textFieldStyle(.plain)
                        .onSubmit { searchMemories() }
                }
                .padding(WTheme.Spacing.md)
                .background(WTheme.Colors.surface)
                .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
                .padding(.horizontal, WTheme.Spacing.lg)
                .padding(.top, WTheme.Spacing.md)

                // Cross-surface parity: nightly extract / Dream
                // button. Calls the daemon's `dream` RPC which runs
                // the autoDream learning extraction over the recent
                // session log. Exposed here because Memory is the
                // surface where the extracted observations land.
                dreamButton
                    .padding(.horizontal, WTheme.Spacing.lg)
                    .padding(.top, WTheme.Spacing.sm)

                if let errorMessage {
                    ErrorBanner(
                        message: errorMessage,
                        type: .error,
                        onRetry: { searchMemories() }
                    )
                    .transition(.move(edge: .top).combined(with: .opacity))
                }

                if isLoading {
                    Spacer()
                    ProgressView()
                        .tint(WTheme.Colors.primary)
                    Spacer()
                } else if let errorMessage {
                    Spacer()
                    ErrorState(
                        message: errorMessage,
                        onRetry: { searchMemories() }
                    )
                    Spacer()
                } else if memories.isEmpty {
                    Spacer()
                    VStack(spacing: WTheme.Spacing.md) {
                        Image(systemName: "brain.head.profile")
                            .font(.wotannScaled(size: 40))
                            .foregroundColor(WTheme.Colors.textTertiary)
                        Text("Memory builds over time")
                            .font(WTheme.Typography.headline)
                            .foregroundColor(WTheme.Colors.textSecondary)
                        Text("As you work with WOTANN, it remembers patterns, decisions, and conventions.")
                            .font(WTheme.Typography.subheadline)
                            .foregroundColor(WTheme.Colors.textTertiary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, WTheme.Spacing.xl)
                    }
                    Spacer()
                } else {
                    List {
                        ForEach(memories) { memory in
                            MemoryRow(memory: memory)
                                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                    Button(role: .destructive) {
                                        deleteMemory(memory)
                                    } label: {
                                        Label("Delete", systemImage: "trash")
                                    }
                                    Button {
                                        editingMemory = memory
                                    } label: {
                                        Label("Edit", systemImage: "pencil")
                                    }
                                    .tint(WTheme.Colors.primary)
                                }
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle("Memory")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        showAddSheet = true
                    } label: {
                        Image(systemName: "plus.circle.fill")
                            .foregroundColor(WTheme.Colors.primary)
                    }
                }
            }
            .sheet(isPresented: $showAddSheet) {
                MemoryEditSheet(
                    initial: nil,
                    onSubmit: { content, type, source, confidence in
                        await addMemory(
                            content: content,
                            type: type,
                            source: source,
                            confidence: confidence
                        )
                    }
                )
            }
            .sheet(item: $editingMemory) { memory in
                MemoryEditSheet(
                    initial: memory,
                    onSubmit: { content, type, _, confidence in
                        await updateMemory(
                            memory,
                            content: content,
                            type: type,
                            confidence: confidence
                        )
                    }
                )
            }
            .alert("Memory action failed", isPresented: .init(
                get: { actionError != nil },
                set: { if !$0 { actionError = nil } }
            )) {
                Button("OK", role: .cancel) { actionError = nil }
            } message: {
                Text(actionError ?? "")
            }
            .onAppear { searchMemories() }
        }
    }

    // MARK: - Mutations (Round 9 wires)

    private func addMemory(content: String, type: String, source: String?, confidence: Double) async {
        guard connectionManager.isPaired else {
            actionError = "Pair with the desktop to edit memory."
            return
        }
        do {
            _ = try await connectionManager.rpcClient.memoryAdd(
                content: content,
                type: type,
                source: source,
                confidence: confidence
            )
            showAddSheet = false
            searchMemories()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func updateMemory(_ memory: MemoryResult, content: String, type: String, confidence: Double) async {
        guard connectionManager.isPaired else {
            actionError = "Pair with the desktop to edit memory."
            return
        }
        do {
            try await connectionManager.rpcClient.memoryUpdate(
                id: memory.id.uuidString,
                content: content,
                type: type,
                confidence: confidence
            )
            editingMemory = nil
            searchMemories()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func deleteMemory(_ memory: MemoryResult) {
        guard connectionManager.isPaired else {
            actionError = "Pair with the desktop to edit memory."
            return
        }
        Task {
            do {
                try await connectionManager.rpcClient.memoryDelete(id: memory.id.uuidString)
                searchMemories()
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func searchMemories() {
        guard connectionManager.isPaired else { return }
        isLoading = true
        errorMessage = nil
        Task {
            do {
                let results = try await connectionManager.rpcClient.searchMemory(searchQuery.isEmpty ? "*" : searchQuery)
                await MainActor.run {
                    memories = results
                    isLoading = false
                }
            } catch {
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isLoading = false
                }
            }
        }
    }

    // MARK: - Dream / Nightly Extract (cross-surface parity)

    @ViewBuilder
    private var dreamButton: some View {
        Button(action: runDream) {
            HStack(spacing: WTheme.Spacing.sm) {
                Image(systemName: "moon.stars.fill")
                    .foregroundColor(WTheme.Colors.primary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(isDreaming
                        ? "Running nightly extract..."
                        : (dreamCompleted ? "Nightly extract complete" : "Run nightly extract"))
                        .font(WTheme.Typography.subheadline)
                        .foregroundColor(WTheme.Colors.textPrimary)
                    Text("Distill recent sessions into durable patterns and cases")
                        .font(WTheme.Typography.caption2)
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
                Spacer()
                if isDreaming {
                    ProgressView()
                        .tint(WTheme.Colors.primary)
                } else if dreamCompleted {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundColor(WTheme.Colors.success)
                } else {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(WTheme.Colors.textTertiary)
                }
            }
            .padding(WTheme.Spacing.md)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(WTheme.Colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: WTheme.Radius.md))
        }
        .buttonStyle(.plain)
        .disabled(isDreaming || !connectionManager.isPaired)
        .accessibilityLabel("Run nightly extract")
    }

    private func runDream() {
        guard connectionManager.isPaired else {
            actionError = "Pair with the desktop to run the nightly extract."
            return
        }
        guard !isDreaming else { return }
        isDreaming = true
        dreamCompleted = false
        Task {
            do {
                try await connectionManager.rpcClient.triggerDream()
                await MainActor.run {
                    isDreaming = false
                    dreamCompleted = true
                }
                // Refresh memories so the freshly-extracted entries
                // appear immediately.
                searchMemories()
            } catch {
                await MainActor.run {
                    isDreaming = false
                    actionError = "Nightly extract failed: \(error.localizedDescription)"
                }
            }
        }
    }
}

// MARK: - MemoryRow

struct MemoryRow: View {
    let memory: MemoryResult

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            HStack {
                Text(memory.type)
                    .font(WTheme.Typography.caption)
                    .foregroundColor(WTheme.Colors.primary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(WTheme.Colors.primary.opacity(0.1))
                    .clipShape(Capsule())
                Spacer()
                Text(memory.timestamp, style: .relative)
                    .font(WTheme.Typography.caption2)
                    .foregroundColor(WTheme.Colors.textTertiary)
            }
            Text(memory.content)
                .font(WTheme.Typography.subheadline)
                .foregroundColor(WTheme.Colors.textPrimary)
                .lineLimit(3)
            HStack {
                Text("Relevance: \(Int(memory.relevance * 100))%")
                    .font(WTheme.Typography.caption2)
                    .foregroundColor(WTheme.Colors.textTertiary)
            }
        }
        .padding(.vertical, WTheme.Spacing.xs)
    }
}

// MARK: - MemoryEditSheet (Round 9)
//
// Used for both add (initial=nil) and edit (initial!=nil). Submits via
// the parent's async closure; the parent owns RPC invocation + reload.
// Kept simple: a textarea + type picker + confidence stepper. Future
// enhancement is per-type schema (e.g. case requires `caseTitle`).
private struct MemoryEditSheet: View {
    let initial: MemoryResult?
    let onSubmit: (_ content: String, _ type: String, _ source: String?, _ confidence: Double) async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var content: String = ""
    @State private var type: String = "feedback"
    @State private var source: String = ""
    @State private var confidence: Double = 0.8
    @State private var submitting = false

    private let memoryTypes = ["case", "pattern", "decision", "feedback", "project", "reference"]

    var body: some View {
        NavigationStack {
            Form {
                Section("Content") {
                    TextField("What should WOTANN remember?", text: $content, axis: .vertical)
                        .lineLimit(3...8)
                }
                Section("Type") {
                    Picker("Type", selection: $type) {
                        ForEach(memoryTypes, id: \.self) { t in
                            Text(t.capitalized).tag(t)
                        }
                    }
                    .pickerStyle(.menu)
                }
                Section("Confidence") {
                    HStack {
                        Slider(value: $confidence, in: 0...1, step: 0.05)
                        Text(String(format: "%.2f", confidence))
                            .monospacedDigit()
                            .foregroundColor(WTheme.Colors.textSecondary)
                    }
                }
                if initial == nil {
                    Section("Source (optional)") {
                        TextField("e.g. ios/manual", text: $source)
                    }
                }
            }
            .navigationTitle(initial == nil ? "New memory" : "Edit memory")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            submitting = true
                            await onSubmit(
                                content.trimmingCharacters(in: .whitespacesAndNewlines),
                                type,
                                source.isEmpty ? nil : source,
                                confidence
                            )
                            submitting = false
                        }
                    }
                    .disabled(submitting || content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear {
                if let initial {
                    content = initial.content
                    type = initial.type
                    confidence = initial.relevance
                }
            }
        }
    }
}

#Preview {
    MemoryBrowserView()
        .preferredColorScheme(.dark)
}

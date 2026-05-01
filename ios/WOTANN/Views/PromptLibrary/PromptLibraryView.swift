import SwiftUI

// MARK: - PromptTemplate

struct PromptTemplate: Identifiable, Codable {
    let id: UUID
    var title: String
    var prompt: String
    var category: String
    var isFavorite: Bool
    let createdAt: Date

    init(
        id: UUID = UUID(),
        title: String,
        prompt: String,
        category: String = "General",
        isFavorite: Bool = false,
        createdAt: Date = .now
    ) {
        self.id = id
        self.title = title
        self.prompt = prompt
        self.category = category
        self.isFavorite = isFavorite
        self.createdAt = createdAt
    }
}

// MARK: - PromptLibraryView

/// Searchable prompt library with categories, favorites, and one-tap use.
///
/// Round 8: backed by the daemon-side `SnippetStore` via
/// `SnippetSyncManager`. UserDefaults remains as an offline cache so
/// the view continues to function when the desktop daemon is
/// unreachable. A snippet authored here syncs to Desktop CommandPalette
/// + `wotann snip` CLI; conversely, anything saved on those surfaces
/// shows up here on the next refresh.
struct PromptLibraryView: View {
    @EnvironmentObject var appState: AppState
    @EnvironmentObject var connectionManager: ConnectionManager
    @Environment(\.dismiss) private var dismiss
    @StateObject private var sync = SnippetSyncManager()
    @State private var searchQuery = ""
    @State private var selectedCategory: String?
    @State private var showAddSheet = false
    @State private var pendingVariableSnippet: PromptTemplate?
    @State private var pendingVariableNames: [String] = []
    @State private var pendingVariableValues: [String: String] = [:]

    /// View-level accessor for the synced prompt list. Falls back to
    /// the bundled default catalogue when the sync manager has zero
    /// entries (first-launch UX) so the user always sees something
    /// rather than an empty screen.
    private var templates: [PromptTemplate] {
        sync.templates.isEmpty ? Self.defaultTemplates : sync.templates
    }

    var categories: [String] {
        Array(Set(templates.map(\.category))).sorted()
    }

    var filteredTemplates: [PromptTemplate] {
        var result = templates
        if let cat = selectedCategory {
            result = result.filter { $0.category == cat }
        }
        if !searchQuery.isEmpty {
            result = result.filter {
                $0.title.localizedCaseInsensitiveContains(searchQuery) ||
                $0.prompt.localizedCaseInsensitiveContains(searchQuery)
            }
        }
        return result.sorted { ($0.isFavorite ? 0 : 1) < ($1.isFavorite ? 0 : 1) }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                categoryPicker
                templateList
            }
            .background(WTheme.Colors.background)
            .navigationTitle("Prompt Library")
            .navigationBarTitleDisplayMode(.large)
            .searchable(text: $searchQuery, prompt: "Search prompts...")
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
                AddPromptSheet { newTemplate in
                    Task {
                        await sync.add(newTemplate, rpc: connectionManager.rpcClient)
                    }
                }
            }
            .sheet(item: $pendingVariableSnippet) { snippet in
                SnippetVariableSheet(
                    snippetTitle: snippet.title,
                    variableNames: pendingVariableNames,
                    initialValues: pendingVariableValues,
                    onCancel: {
                        pendingVariableSnippet = nil
                        pendingVariableValues = [:]
                        pendingVariableNames = []
                    },
                    onConfirm: { values in
                        let template = snippet
                        pendingVariableSnippet = nil
                        pendingVariableValues = [:]
                        pendingVariableNames = []
                        runUseTemplate(template, vars: values)
                    }
                )
            }
            .refreshable {
                await sync.refresh(rpc: connectionManager.rpcClient)
            }
            .onAppear {
                Task {
                    await sync.refresh(rpc: connectionManager.rpcClient)
                }
                consumeDeepLinkSnippetIfPresent()
            }
            .onChange(of: appState.deepLinkDestination) { _, _ in
                consumeDeepLinkSnippetIfPresent()
            }
        }
    }

    /// Round 9 — RunSnippetIntent (Siri/Spotlight) writes the user's
    /// chosen snippet title into appState.deepLinkPayload with
    /// destination = "snippet". This view is the receiver: when
    /// destination matches we look up the snippet by title (case-
    /// insensitive prefix match so "Code Review" matches a typed
    /// "code review prompt") and run useTemplate(_:) via the existing
    /// path — render via daemon, dispatch chat, donate intent. Both
    /// destination + payload are cleared after consumption so a
    /// subsequent foreground without a fresh intent doesn't re-run
    /// the same snippet.
    private func consumeDeepLinkSnippetIfPresent() {
        guard appState.deepLinkDestination == "snippet" else { return }
        let target = (appState.deepLinkPayload ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        // Clear the slot first so a re-render doesn't re-fire.
        appState.deepLinkDestination = nil
        appState.deepLinkPayload = nil
        guard !target.isEmpty else { return }
        let candidates = templates
        let exact = candidates.first { $0.title.lowercased() == target }
        let prefix = candidates.first { $0.title.lowercased().hasPrefix(target) }
        let contains = candidates.first { $0.title.lowercased().contains(target) }
        if let template = exact ?? prefix ?? contains {
            useTemplate(template)
        }
    }

    // MARK: - Category Picker

    private var categoryPicker: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: WTheme.Spacing.sm) {
                CategoryChip(label: "All", isSelected: selectedCategory == nil) {
                    selectedCategory = nil
                }
                ForEach(categories, id: \.self) { cat in
                    CategoryChip(label: cat, isSelected: selectedCategory == cat) {
                        selectedCategory = cat
                    }
                }
            }
            .padding(.horizontal, WTheme.Spacing.lg)
            .padding(.vertical, WTheme.Spacing.sm)
        }
    }

    // MARK: - Template List

    private var templateList: some View {
        List {
            ForEach(filteredTemplates) { template in
                Button {
                    useTemplate(template)
                } label: {
                    PromptTemplateRow(template: template)
                }
                .buttonStyle(.plain)
                .swipeActions(edge: .leading) {
                    Button {
                        toggleFavorite(template)
                    } label: {
                        Label(
                            template.isFavorite ? "Unfavorite" : "Favorite",
                            systemImage: template.isFavorite ? "star.slash" : "star.fill"
                        )
                    }
                    .tint(WTheme.Colors.warning)
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    Button(role: .destructive) {
                        deleteTemplate(template)
                    } label: {
                        Label("Delete", systemImage: "trash")
                    }
                }
            }
            .listRowBackground(WTheme.Colors.surface)
        }
        .listStyle(.plain)
    }

    // MARK: - Actions

    /// Round 9 fix for cross-surface CRIT #1+#2: previously this only
    /// added the user's message to a fresh conversation and switched
    /// tabs — the agent never replied because there was no chat.send,
    /// and the daemon's snippet useCount/lastUsedAt never incremented
    /// because there was no snippet.use call. Mirror's the Desktop
    /// SnippetPanel.useInChat (SnippetPanel.tsx:255-301) shape:
    ///
    ///   1. Render variables + bump daemon useCount via `snippet.use`
    ///      (when the daemon is reachable — falls through to the local
    ///      template text when offline so the feature still works).
    ///   2. Create a new conversation with sensible provider/model.
    ///   3. Hand the rendered text to ChatView via `appState.pendingDispatch`,
    ///      which the receiving ChatView consumes on appear and dispatches
    ///      through the existing `viewModel.sendMessage()` path — same
    ///      streaming/RPC plumbing as a manually-typed prompt.
    ///   4. Donate to Siri/Spotlight, switch tabs, dismiss.
    /// Round 9 helper — extract `{{var}}` placeholders from a template.
    /// Mirrors the daemon's extractVariables (snippet-store.ts) so the
    /// iOS picker can preview which variables will be requested before
    /// the daemon round-trip. Pure regex; no daemon needed.
    private func extractVariablesFromTemplate(_ body: String) -> [String] {
        let pattern = "\\{\\{\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\}\\}"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        let range = NSRange(body.startIndex..<body.endIndex, in: body)
        let matches = regex.matches(in: body, range: range)
        var seen = Set<String>()
        var ordered: [String] = []
        for match in matches {
            guard match.numberOfRanges > 1,
                  let r = Range(match.range(at: 1), in: body) else { continue }
            let name = String(body[r])
            if !seen.contains(name) {
                seen.insert(name)
                ordered.append(name)
            }
        }
        return ordered
    }

    private func useTemplate(_ template: PromptTemplate) {
        HapticService.shared.trigger(.buttonTap)
        // Round 9: if the template has unfilled {{vars}} placeholders,
        // open the variable picker FIRST instead of sending the raw
        // template text (which would leak literal "{{name}}" into
        // the chat). Mirrors Desktop SnippetPanel's variable form.
        let detectedVars = extractVariablesFromTemplate(template.prompt)
        if !detectedVars.isEmpty {
            pendingVariableSnippet = template
            pendingVariableNames = detectedVars
            pendingVariableValues = Dictionary(uniqueKeysWithValues: detectedVars.map { ($0, "") })
            return
        }
        runUseTemplate(template, vars: [:])
    }

    private func runUseTemplate(_ template: PromptTemplate, vars: [String: String]) {
        // Round 9 fix: connectionManager.rpcClient is a non-Optional
        // RPCClient instance, so the original `if let rpc, let
        // snippetId` was a compile error (RPCClient isn't Optional).
        // We capture it as a plain `let`, then guard only on
        // `snippetId` (which IS optional — offline-only snippets
        // never got a daemon-side id assigned). The rpc.snippetUse
        // call still no-ops when the websocket isn't connected; the
        // catch below handles that path.
        let rpc = connectionManager.rpcClient
        let snippetId = sync.daemonId(for: template)
        Task {
            // Step 1 — render via daemon when possible. Best-effort:
            // a network failure or offline-only template falls through
            // with `template.prompt` so the user still gets the snippet.
            var renderedText = template.prompt
            if let snippetId {
                do {
                    let result = try await rpc.snippetUse(id: snippetId, vars: vars)
                    if result.missingVars.isEmpty {
                        renderedText = result.rendered
                    } else {
                        // Best-effort local substitution for offline-only
                        // entries OR when the user provided some but not
                        // all variables. Leaves any unresolved {{name}}
                        // visible in the chat so the user can hand-fill.
                        renderedText = applyVariablesLocally(template.prompt, vars: vars)
                    }
                } catch {
                    // Daemon offline / RPC error — apply vars locally so
                    // the user's input isn't wasted; the chat composer
                    // gets the resolved text.
                    renderedText = applyVariablesLocally(template.prompt, vars: vars)
                }
            } else {
                // Offline-only snippet (no daemon binding); apply vars
                // locally with the same regex pattern the daemon uses.
                renderedText = applyVariablesLocally(template.prompt, vars: vars)
            }
            let trimmed = renderedText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                await MainActor.run { dismiss() }
                return
            }

            // Step 2-4 — create conversation + cross-tab handoff on
            // the main actor so SwiftUI publishes are coherent.
            await MainActor.run {
                let conversation = Conversation(
                    title: template.title,
                    provider: appState.currentProvider,
                    model: appState.currentModel
                )
                appState.addConversation(conversation)
                appState.pendingDispatch = PendingDispatch(
                    conversationId: conversation.id,
                    text: trimmed
                )
                IntentDonationService.shared.donateSnippet(title: template.title)
                appState.activeTab = 1
                dismiss()
            }
        }
    }

    private func toggleFavorite(_ template: PromptTemplate) {
        Task {
            await sync.toggleFavorite(template, rpc: connectionManager.rpcClient)
        }
    }

    private func deleteTemplate(_ template: PromptTemplate) {
        Task {
            await sync.delete(template, rpc: connectionManager.rpcClient)
        }
    }

    // MARK: - Default Templates

    static let defaultTemplates: [PromptTemplate] = [
        PromptTemplate(title: "Code Review", prompt: "Review this code for bugs, security issues, and improvements. Be specific about line numbers and suggest fixes.", category: "Development"),
        PromptTemplate(title: "Write Tests", prompt: "Write comprehensive unit tests for the current module. Cover edge cases, error paths, and happy paths. Use the project's existing test framework.", category: "Development"),
        PromptTemplate(title: "Refactor", prompt: "Refactor this code to improve readability and maintainability. Keep the same behavior. Explain each change.", category: "Development"),
        PromptTemplate(title: "Debug This", prompt: "I'm seeing an unexpected behavior. Help me debug by analyzing the code flow, identifying potential causes, and suggesting fixes.", category: "Development"),
        PromptTemplate(title: "Explain Code", prompt: "Explain what this code does, step by step. Include the architectural patterns used and any potential issues.", category: "Learning"),
        PromptTemplate(title: "Security Audit", prompt: "Perform a security audit of this codebase. Check for OWASP Top 10, secrets in code, insecure dependencies, and injection vulnerabilities.", category: "Security"),
        PromptTemplate(title: "API Design", prompt: "Design a REST API for this feature. Include endpoints, request/response schemas, authentication, pagination, and error handling.", category: "Architecture"),
        PromptTemplate(title: "Migration Plan", prompt: "Create a step-by-step migration plan from the current implementation to the proposed new architecture. Include rollback steps.", category: "Architecture"),
        PromptTemplate(title: "Write Docs", prompt: "Generate documentation for this module. Include overview, setup instructions, API reference, and usage examples.", category: "Documentation"),
        PromptTemplate(title: "Performance Audit", prompt: "Analyze this code for performance bottlenecks. Profile the hot paths, suggest optimizations, and estimate impact.", category: "Performance"),
    ]
}

// MARK: - CategoryChip

private struct CategoryChip: View {
    let label: String
    let isSelected: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            Text(label)
                .font(WTheme.Typography.caption)
                .fontWeight(.medium)
                .foregroundColor(isSelected ? .white : WTheme.Colors.textSecondary)
                .padding(.horizontal, WTheme.Spacing.md)
                .padding(.vertical, WTheme.Spacing.xs)
                .background(isSelected ? WTheme.Colors.primary : WTheme.Colors.surface)
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - PromptTemplateRow

private struct PromptTemplateRow: View {
    let template: PromptTemplate

    var body: some View {
        VStack(alignment: .leading, spacing: WTheme.Spacing.xs) {
            HStack {
                if template.isFavorite {
                    Image(systemName: "star.fill")
                        .font(.caption2)
                        .foregroundColor(WTheme.Colors.warning)
                }
                Text(template.title)
                    .font(WTheme.Typography.subheadline)
                    .fontWeight(.semibold)
                    .foregroundColor(WTheme.Colors.textPrimary)

                Spacer()

                Text(template.category)
                    .font(WTheme.Typography.caption2)
                    .foregroundColor(WTheme.Colors.primary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(WTheme.Colors.primary.opacity(0.1))
                    .clipShape(Capsule())
            }

            Text(template.prompt)
                .font(WTheme.Typography.caption)
                .foregroundColor(WTheme.Colors.textTertiary)
                .lineLimit(2)
        }
        .padding(.vertical, WTheme.Spacing.xs)
        .contentShape(Rectangle())
    }
}

// MARK: - AddPromptSheet

private struct AddPromptSheet: View {
    let onAdd: (PromptTemplate) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var prompt = ""
    @State private var category = "General"

    private let categories = ["General", "Development", "Security", "Architecture", "Documentation", "Learning", "Performance", "Custom"]

    var body: some View {
        NavigationStack {
            Form {
                Section("Template") {
                    TextField("Title", text: $title)
                    TextField("Prompt", text: $prompt, axis: .vertical)
                        .lineLimit(3...8)
                }

                Section("Category") {
                    Picker("Category", selection: $category) {
                        ForEach(categories, id: \.self) { cat in
                            Text(cat).tag(cat)
                        }
                    }
                    .pickerStyle(.menu)
                }
            }
            .scrollContentBackground(.hidden)
            .background(WTheme.Colors.background)
            .navigationTitle("New Template")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        onAdd(PromptTemplate(title: title, prompt: prompt, category: category))
                        dismiss()
                    }
                    .disabled(title.isEmpty || prompt.isEmpty)
                }
            }
        }
    }
}

// MARK: - SnippetVariableSheet (Round 9)
//
// Inline form for filling in a snippet's `{{var}}` placeholders before
// dispatch. Mirrors the variable form in Desktop SnippetPanel.tsx so
// the iOS path doesn't leak literal `{{name}}` into chat when a
// snippet has unfilled placeholders. Submission hands the values
// back to the parent which routes through runUseTemplate(_:vars:).
private struct SnippetVariableSheet: View {
    let snippetTitle: String
    let variableNames: [String]
    let initialValues: [String: String]
    let onCancel: () -> Void
    let onConfirm: ([String: String]) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var values: [String: String] = [:]
    @FocusState private var focusedField: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Variables") {
                    ForEach(variableNames, id: \.self) { name in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(name)
                                .font(WTheme.Typography.caption)
                                .foregroundColor(WTheme.Colors.textSecondary)
                            TextField(
                                name,
                                text: Binding(
                                    get: { values[name] ?? "" },
                                    set: { values[name] = $0 }
                                ),
                                axis: .vertical
                            )
                            .lineLimit(1...3)
                            .focused($focusedField, equals: name)
                        }
                    }
                }
            }
            .navigationTitle(snippetTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        onCancel()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Use") {
                        onConfirm(values)
                        dismiss()
                    }
                    .disabled(variableNames.contains { (values[$0] ?? "").isEmpty })
                }
            }
            .onAppear {
                values = initialValues
                focusedField = variableNames.first
            }
        }
    }
}

// MARK: - Local variable substitution (Round 9)
//
// Daemon-side renderSnippet (snippet-store.ts) substitutes every
// `{{var}}` with the value, leaving unbound placeholders intact and
// reporting them in `missingVars`. We mirror that contract on iOS so
// offline-only snippets and partial-fill cases produce the same
// rendered output the daemon would.
private func applyVariablesLocally(_ body: String, vars: [String: String]) -> String {
    var rendered = body
    for (name, value) in vars where !value.isEmpty {
        // Match `{{ name }}` with optional whitespace, case-sensitive
        // identifier match — matches the daemon regex
        // /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g.
        let pattern = "\\{\\{\\s*\(NSRegularExpression.escapedPattern(for: name))\\s*\\}\\}"
        if let regex = try? NSRegularExpression(pattern: pattern) {
            let range = NSRange(rendered.startIndex..<rendered.endIndex, in: rendered)
            rendered = regex.stringByReplacingMatches(
                in: rendered,
                range: range,
                withTemplate: NSRegularExpression.escapedTemplate(for: value)
            )
        }
    }
    return rendered
}

#Preview {
    PromptLibraryView()
        .environmentObject(AppState())
        .environmentObject(ConnectionManager())
        .preferredColorScheme(.dark)
}

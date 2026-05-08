import Foundation
import Combine
import os.log

// MARK: - ProviderInfo

/// Describes a provider available on the desktop WOTANN instance.
/// Synced via the `providers.list` RPC and rendered in Settings → Providers.
struct ProviderInfo: Identifiable, Hashable {
    /// Stable provider identifier (e.g. "anthropic", "openai"). Used as the list key.
    let id: String
    /// User-facing display name (e.g. "Anthropic").
    let name: String
    /// Whether the provider has credentials configured on the desktop.
    let isConfigured: Bool
    /// Models exposed by this provider.
    let models: [String]
    /// Rich model metadata when the daemon includes capability flags.
    let modelDetails: [ProviderModelInfo]
    /// The default model the desktop will use for this provider, if any.
    let defaultModel: String?
    /// The daemon-reported credential method currently stored, if any.
    let credentialMethod: String?
    /// Auth methods supported by the provider's desktop ProviderService spec.
    let supportedMethods: [String]
    /// Provider docs URL from the desktop catalog, used for setup help.
    let docsUrl: String?
}

struct ProviderModelInfo: Identifiable, Hashable {
    let id: String
    let name: String
    let supportsVision: Bool?
    let supportsTools: Bool?
    let supportsThinking: Bool?
}

// MARK: - PendingDispatch (Round 9)

/// A prompt destined for the chat tab from another surface (Snippet
/// Library, Siri intent, share-sheet deep link, etc.). The receiving
/// `ChatView` reads this once on appear/change, hands the text to its
/// `inputText`, triggers a `sendMessage()`, and clears the slot.
struct PendingDispatch: Equatable {
    let conversationId: UUID
    let text: String
}

// MARK: - AppState

/// Global app state for the WOTANN iOS companion.
@MainActor
final class AppState: ObservableObject {
    @Published var conversations: [Conversation] = []
    @Published var activeConversationId: UUID?
    @Published var agents: [AgentTask] = []
    @Published var costSnapshot: CostSnapshot = .empty
    @Published var availableProviders: [ProviderInfo] = []
    @Published var isLoading = false
    // Provider neutrality fix: empty string is the "not configured" sentinel.
    // First-pair onboarding populates these from the user's actual configured
    // provider/model. No implicit anthropic / claude-opus-4-6 bias.
    @Published var currentProvider = ""
    @Published var currentModel = ""
    @Published var activeTab: Int = 0
    @Published var showMeetModeSheet = false
    @Published var deepLinkAgentId: UUID?
    @Published var deepLinkDestination: String?
    /// User's selected text payload for Writing Tools (rewrite/summarize/expand)
    /// + Ask intents. Set by `processControlIntentRequests` (WOTANNApp.swift)
    /// from the @Parameter the iOS Writing Tools host passes through. Cleared
    /// by the receiving view once it consumes the payload.
    @Published var deepLinkPayload: String?

    // MARK: - Pending Dispatch (Round 9)
    //
    // Cross-tab "send this prompt as the next assistant turn" channel.
    // PromptLibraryView (and other surfaces — Siri intent results, deep
    // links from the share sheet) populate `pendingDispatch` with the
    // conversation id + rendered prompt text, then switch `activeTab`
    // to the chat view. ChatView's `onAppear` / `onChange` observer
    // matches `conversationId` against the pending entry, hands the
    // text to `viewModel.inputText`, and triggers `sendMessage()`.
    //
    // Why this isn't just a delegate callback: PromptLibraryView and
    // ChatView are siblings in the TabView, not a navigation stack —
    // there is no parent ViewModel to thread a closure through, and
    // the iOS rendering lifecycle reuses a single ChatView per
    // conversation across tab switches. A published `AppState` field
    // is the canonical SwiftUI cross-tab handoff.
    //
    // Lifecycle: set by sender, consumed exactly once by receiver, then
    // cleared. If the receiver never reads it (e.g. user backs out of
    // the chat tab before it loads), the next reader on a different
    // conversation id sees an unrelated payload — guarded by the
    // `conversationId == pendingDispatch?.conversationId` match.
    @Published var pendingDispatch: PendingDispatch?

    /// Observer for reconnect-triggered re-syncs.
    private var reconnectSubscription: AnyCancellable?

    // S5-11: Live Activities are managed by `LiveActivityManager.shared`.
    // Keeping a thin reference on AppState avoids threading it through every
    // call site while preserving the single source of truth in the manager.
    private let liveActivities = LiveActivityManager.shared

    // MARK: - Debounce State (S4-22)
    //
    // High-frequency streaming updates (per-token deltas from the daemon) fan
    // into `updateConversation`. Without coalescing, every token publishes a
    // new `conversations` array, re-rendering every ConversationRow. We batch
    // the writes for each conversation on a 300 ms trailing window so SwiftUI
    // receives one publish per window instead of one per token.
    //
    // Structural edits (add/remove) bypass debouncing so they remain visible
    // immediately — only repeated in-place mutations on a single conversation
    // are coalesced.

    /// Pending transforms keyed by conversation id. Applied in arrival order
    /// when the debounce task fires.
    private var pendingConversationTransforms: [UUID: [(inout Conversation) -> Void]] = [:]

    /// Per-conversation debounce task. Cancelled and replaced on each call so
    /// only the last-scheduled task fires.
    private var debounceTasks: [UUID: Task<Void, Never>] = [:]

    /// 300 ms trailing window. Tuned so a sub-second stream produces at most
    /// ~3 re-renders/sec while keeping the apparent latency well under one
    /// screen refresh at 60 Hz.
    private static let conversationDebounceNanos: UInt64 = 300_000_000

    private static let appStateLog = Logger(subsystem: "com.wotann.ios", category: "AppState")

    /// Shared UserDefaults for widget data exchange.
    private let sharedDefaults = UserDefaults(suiteName: "group.com.wotann.shared")

    var activeConversation: Conversation? {
        conversations.first { $0.id == activeConversationId }
    }

    var activeAgents: [AgentTask] {
        agents.filter { $0.status.isActive }
    }

    var todayCost: Double { costSnapshot.todayTotal }
    var sessionCost: Double { costSnapshot.sessionTotal }

    // MARK: - Conversation Mutations (Immutable-Style)

    func addConversation(_ conversation: Conversation) {
        var updated = conversations
        updated.insert(conversation, at: 0)
        conversations = updated
        activeConversationId = conversation.id
        writeRecentConversationsToSharedDefaults()
    }

    /// Synchronously mutate a conversation. Publishes `conversations`
    /// immediately. Use for structural changes (title renames, archive toggles)
    /// where the user expects an immediate UI response.
    func updateConversation(_ id: UUID, transform: (inout Conversation) -> Void) {
        guard let index = conversations.firstIndex(where: { $0.id == id }) else { return }
        var updated = conversations
        var conv = updated[index]
        transform(&conv)
        updated[index] = conv
        conversations = updated
        writeRecentConversationsToSharedDefaults()
    }

    /// Debounced conversation mutation. Queues the transform on a 300 ms
    /// trailing window keyed by conversation id so high-frequency stream deltas
    /// coalesce into a single publish. The closure must be `@Sendable` so it
    /// can cross the await suspension point safely.
    ///
    /// Ordering is preserved: queued transforms are replayed in arrival order
    /// against whatever the current conversation happens to be when the window
    /// fires. Callers that need immediate UI feedback should call
    /// `updateConversation(_:transform:)` directly.
    func updateConversationDebounced(
        _ id: UUID,
        transform: @escaping @Sendable (inout Conversation) -> Void
    ) {
        pendingConversationTransforms[id, default: []].append(transform)

        debounceTasks[id]?.cancel()
        debounceTasks[id] = Task { @MainActor [weak self] in
            // Sleep for the trailing window. If cancelled mid-sleep the
            // CancellationError short-circuits before we apply anything.
            do {
                try await Task.sleep(nanoseconds: Self.conversationDebounceNanos)
            } catch {
                return
            }
            guard let self else { return }
            self.flushPendingConversationUpdates(id: id)
        }
    }

    /// Apply every queued transform for `id` in arrival order with a single
    /// publish on `conversations`. Public so the UI can force a flush on view
    /// disappearance or on force-close paths.
    func flushPendingConversationUpdates(id: UUID) {
        guard let transforms = pendingConversationTransforms.removeValue(forKey: id),
              !transforms.isEmpty,
              let index = conversations.firstIndex(where: { $0.id == id }) else {
            debounceTasks.removeValue(forKey: id)
            return
        }
        debounceTasks.removeValue(forKey: id)

        var updated = conversations
        var conv = updated[index]
        for transform in transforms {
            transform(&conv)
        }
        updated[index] = conv
        conversations = updated
        writeRecentConversationsToSharedDefaults()
    }

    /// Flush every pending conversation window. Call on backgrounding or before
    /// destructive operations (archive, delete) so no streamed content is lost.
    func flushAllPendingConversationUpdates() {
        for id in Array(pendingConversationTransforms.keys) {
            flushPendingConversationUpdates(id: id)
        }
    }

    func removeConversation(_ id: UUID) {
        conversations = conversations.filter { $0.id != id }
        if activeConversationId == id {
            activeConversationId = conversations.first?.id
        }
        writeRecentConversationsToSharedDefaults()
    }

    @discardableResult
    func stagePromptDispatch(
        _ prompt: String,
        conversationId: UUID? = nil,
        title explicitTitle: String? = nil,
        provider: String? = nil,
        model: String? = nil
    ) -> UUID? {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        if let conversationId,
           conversations.contains(where: { $0.id == conversationId }) {
            updateConversation(conversationId) { conversation in
                if let provider, !provider.isEmpty {
                    conversation.provider = provider
                }
                if let model, !model.isEmpty {
                    conversation.model = model
                }
            }
            activeConversationId = conversationId
            pendingDispatch = PendingDispatch(conversationId: conversationId, text: trimmed)
            activeTab = 1
            deepLinkDestination = "chat"
            return conversationId
        }

        let trimmedExplicitTitle = explicitTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackTitle = String(trimmed.prefix(48)).trimmingCharacters(in: .whitespacesAndNewlines)
        let conversation = Conversation(
            title: trimmedExplicitTitle?.isEmpty == false
                ? trimmedExplicitTitle!
                : (fallbackTitle.isEmpty ? "New Chat" : fallbackTitle),
            provider: provider ?? currentProvider,
            model: model ?? currentModel
        )
        addConversation(conversation)
        pendingDispatch = PendingDispatch(conversationId: conversation.id, text: trimmed)
        activeTab = 1
        deepLinkDestination = "chat"
        return conversation.id
    }

    // MARK: - Agent Mutations

    func updateAgent(_ id: UUID, transform: (inout AgentTask) -> Void) {
        guard let index = agents.firstIndex(where: { $0.id == id }) else { return }
        var updated = agents
        var agent = updated[index]
        let previousStatus = agent.status
        transform(&agent)
        updated[index] = agent
        agents = updated
        writeAgentStatusToSharedDefaults()

        // A4: fire push notifications when an agent transitions into a
        // terminal state so users don't have to keep the app in the
        // foreground to know the task is done.
        if previousStatus != agent.status {
            switch agent.status {
            case .completed:
                NotificationService.shared.notifyTaskComplete(title: agent.title, taskId: agent.id)
            case .failed:
                NotificationService.shared.notifyTaskFailed(
                    title: agent.title,
                    error: agent.errorMessage ?? "Unknown error",
                    taskId: agent.id
                )
            case .approvalRequired:
                NotificationService.shared.notifyApprovalRequired(title: agent.title, taskId: agent.id)
            default:
                break
            }
        }

        // S5-11: Live Activity lifecycle mirrors agent status transitions.
        // LiveActivityManager.shared is the owner; AppState just forwards
        // state. Unknown ids are no-ops so dispatching from non-started
        // paths is safe.
        if agent.status == .completed || agent.status == .failed || agent.status == .cancelled {
            liveActivities.end(
                id: id,
                outcome: LiveActivityOutcome(
                    progress: agent.progress,
                    status: agent.status.displayName,
                    cost: agent.cost,
                    elapsedSeconds: Int(agent.duration)
                )
            )
        } else {
            liveActivities.updateTaskRun(
                id: id,
                title: agent.title,
                progress: agent.progress,
                status: agent.status.displayName,
                cost: agent.cost,
                elapsedSeconds: Int(agent.duration)
            )
        }
    }

    func addAgent(_ agent: AgentTask) {
        var updated = agents
        updated.insert(agent, at: 0)
        agents = updated
        writeAgentStatusToSharedDefaults()

        // S5-11: surface the new task in Dynamic Island + Lock Screen so the
        // user sees progress without returning to the app.
        liveActivities.startTaskRun(
            id: agent.id,
            title: agent.title,
            provider: agent.provider,
            model: agent.model
        )
    }

    // MARK: - Sync

    func syncFromDesktop(using rpcClient: RPCClient) async {
        // On first call, subscribe to connection transitions so we re-sync
        // automatically whenever the underlying RPC connection comes back up
        // after a reconnect. The subscription is idempotent — re-invoking
        // `syncFromDesktop` is safe.
        if reconnectSubscription == nil {
            reconnectSubscription = rpcClient.$isConnected
                .removeDuplicates()
                .receive(on: DispatchQueue.main)
                .sink { [weak self, weak rpcClient] connected in
                    guard connected, let self, let client = rpcClient else { return }
                    Task { @MainActor in
                        await self.syncFromDesktop(using: client)
                    }
                }
        }

        isLoading = true
        defer { isLoading = false }

        async let convos = try? rpcClient.getConversations()
        async let tasks = try? rpcClient.getAgents()
        async let cost = try? rpcClient.getCost()
        async let providers = try? rpcClient.getProviders()

        let (c, t, cs, p) = await (convos, tasks, cost, providers)
        if let c {
            conversations = mergeConversationSummaries(c)
        }
        if let t {
            agents = t
        }
        if let cs {
            costSnapshot = cs
        }
        if let p {
            availableProviders = Self.decodeProviders(p)
            if let active = Self.decodeActiveProvider(p) {
                currentProvider = active.provider
                currentModel = active.model
            }
        }
        writeAgentStatusToSharedDefaults()
        writeCostToSharedDefaults()
        writeRecentConversationsToSharedDefaults()
    }

    private func mergeConversationSummaries(_ remote: [Conversation]) -> [Conversation] {
        let localById = Dictionary(uniqueKeysWithValues: conversations.map { ($0.id, $0) })
        let remoteIds = Set(remote.map(\.id))

        var merged = remote.map { incoming -> Conversation in
            guard let local = localById[incoming.id] else { return incoming }

            var out = incoming
            if incoming.messages.isEmpty && !local.messages.isEmpty {
                out.messages = local.messages
            }
            if out.provider.isEmpty {
                out.provider = local.provider
            }
            if out.model.isEmpty || out.model == "auto" {
                out.model = local.model
            }
            out.cost = max(out.cost, local.cost)
            out.updatedAt = max(out.updatedAt, local.updatedAt)
            return out
        }

        let localOnly = conversations.filter { !remoteIds.contains($0.id) }
        merged.append(contentsOf: localOnly)
        return merged.sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Convert the providers.list RPC response (`[String: RPCValue]`) into a
    /// typed array. Accepts two shapes:
    ///
    /// 1. `{ "providers": [ { id, name, configured, models, defaultModel }, ... ] }`
    /// 2. `{ "<providerId>": { name, configured, models, defaultModel }, ... }`
    static func decodeProviders(_ payload: [String: RPCValue]) -> [ProviderInfo] {
        func parseModels(_ value: RPCValue?) -> [String] {
            guard let array = value?.arrayValue else { return [] }
            return array.compactMap { entry in
                if let s = entry.stringValue { return s }
                return entry.objectValue?["id"]?.stringValue
                    ?? entry.objectValue?["name"]?.stringValue
            }
        }

        func parseModelDetails(_ value: RPCValue?) -> [ProviderModelInfo] {
            guard let array = value?.arrayValue else { return [] }
            return array.compactMap { entry in
                if let s = entry.stringValue {
                    return ProviderModelInfo(
                        id: s,
                        name: s,
                        supportsVision: nil,
                        supportsTools: nil,
                        supportsThinking: nil
                    )
                }
                guard let obj = entry.objectValue,
                      let id = obj["id"]?.stringValue ?? obj["name"]?.stringValue else {
                    return nil
                }
                return ProviderModelInfo(
                    id: id,
                    name: obj["name"]?.stringValue ?? id,
                    supportsVision: obj["supportsVision"]?.boolValue,
                    supportsTools: obj["supportsTools"]?.boolValue ?? obj["supportsToolCalling"]?.boolValue,
                    supportsThinking: obj["supportsThinking"]?.boolValue
                )
            }
        }

        func parseStrings(_ value: RPCValue?) -> [String] {
            guard let array = value?.arrayValue else { return [] }
            return array.compactMap(\.stringValue)
        }

        // Shape 1: { "providers": [...] }
        if let array = payload["providers"]?.arrayValue {
            return array.compactMap { value -> ProviderInfo? in
                guard let obj = value.objectValue else { return nil }
                let id = obj["id"]?.stringValue
                    ?? obj["name"]?.stringValue?.lowercased()
                    ?? ""
                guard !id.isEmpty else { return nil }
                let name = obj["name"]?.stringValue ?? id.capitalized
                let configured = obj["configured"]?.boolValue
                    ?? obj["isConfigured"]?.boolValue
                    ?? obj["enabled"]?.boolValue
                    ?? false
                let models = parseModels(obj["models"])
                let modelDetails = parseModelDetails(obj["models"])
                let defaultModel = obj["defaultModel"]?.stringValue
                    ?? obj["default"]?.stringValue
                return ProviderInfo(
                    id: id,
                    name: name,
                    isConfigured: configured,
                    models: models,
                    modelDetails: modelDetails,
                    defaultModel: defaultModel,
                    credentialMethod: obj["credentialMethod"]?.stringValue,
                    supportedMethods: parseStrings(obj["supportedMethods"]),
                    docsUrl: obj["docsUrl"]?.stringValue
                )
            }
        }

        // Shape 2: top-level dictionary keyed by provider id
        var out: [ProviderInfo] = []
        for (key, value) in payload {
            guard let obj = value.objectValue else { continue }
            let name = obj["name"]?.stringValue ?? key.capitalized
            let configured = obj["configured"]?.boolValue
                ?? obj["isConfigured"]?.boolValue
                ?? obj["enabled"]?.boolValue
                ?? false
            let models = parseModels(obj["models"])
            let modelDetails = parseModelDetails(obj["models"])
            let defaultModel = obj["defaultModel"]?.stringValue
                ?? obj["default"]?.stringValue
            out.append(ProviderInfo(
                id: key,
                name: name,
                isConfigured: configured,
                models: models,
                modelDetails: modelDetails,
                defaultModel: defaultModel,
                credentialMethod: obj["credentialMethod"]?.stringValue,
                supportedMethods: parseStrings(obj["supportedMethods"]),
                docsUrl: obj["docsUrl"]?.stringValue
            ))
        }
        return out.sorted { $0.name.lowercased() < $1.name.lowercased() }
    }

    static func decodeActiveProvider(_ payload: [String: RPCValue]) -> (provider: String, model: String)? {
        if let active = payload["active"]?.objectValue {
            let provider = active["provider"]?.stringValue ?? active["id"]?.stringValue ?? ""
            let model = active["model"]?.stringValue ?? active["defaultModel"]?.stringValue ?? ""
            if !provider.isEmpty || !model.isEmpty {
                return (provider, model)
            }
        }

        let provider = payload["activeProvider"]?.stringValue ?? payload["provider"]?.stringValue ?? ""
        let model = payload["activeModel"]?.stringValue ?? payload["model"]?.stringValue ?? ""
        if !provider.isEmpty || !model.isEmpty {
            return (provider, model)
        }
        return nil
    }

    // MARK: - Live Activity
    //
    // S5-11: the concrete `Activity<TaskProgressAttributes>` surface lives in
    // `LiveActivityManager`. The forwarding paths in `updateAgent` / `addAgent`
    // are the only integration points on AppState.

    // MARK: - Widget Shared Defaults

    /// Write current cost data to shared UserDefaults so the CostWidget can read it.
    func writeCostToSharedDefaults() {
        guard let defaults = sharedDefaults else { return }
        defaults.set(costSnapshot.todayTotal, forKey: "widget.todayCost")
        defaults.set(costSnapshot.weekTotal, forKey: "widget.weekCost")
        defaults.set(costSnapshot.weeklyBudget, forKey: "widget.budget")
        defaults.set(currentProvider, forKey: "widget.provider")
    }

    /// Write the 10 most recent conversation titles to shared UserDefaults
    /// so the Share Extension can show real conversation names.
    func writeRecentConversationsToSharedDefaults() {
        guard let defaults = sharedDefaults else { return }

        let recentTitles = conversations
            .filter { !$0.isArchived }
            .sorted { $0.updatedAt > $1.updatedAt }
            .prefix(10)
            .map(\.title)

        defaults.set(Array(recentTitles), forKey: "recentConversations")
    }

    /// Write current agent status to shared UserDefaults so the AgentStatusWidget can read it.
    func writeAgentStatusToSharedDefaults() {
        guard let defaults = sharedDefaults else { return }

        let agentData: [[String: Any]] = agents.map { agent in
            [
                "id": agent.id.uuidString,
                "name": agent.title,
                "status": agent.status.rawValue,
                "progress": agent.progress,
                "cost": agent.cost,
            ]
        }

        if let jsonData = try? JSONSerialization.data(withJSONObject: agentData),
           let jsonString = String(data: jsonData, encoding: .utf8) {
            defaults.set(jsonString, forKey: "agentStatus")
        }
    }
}

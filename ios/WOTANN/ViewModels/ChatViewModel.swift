import Foundation
import Combine

// MARK: - ChatViewModel

/// Manages the active chat conversation, streaming, and message dispatch.
@MainActor
final class ChatViewModel: ObservableObject {
    @Published var inputText = ""
    @Published var isStreaming = false
    @Published var streamingText = ""
    @Published var errorMessage: String?
    @Published var isEnhancing = false
    @Published var showEnhanceSheet = false
    @Published var enhancedText = ""
    @Published var enhanceImprovements: [String] = []
    /// Round 63 turn-25 (Lane C) — attached image bytes from the
    /// composer's PhotosPicker / camera / video-keyframe pipeline.
    /// Multi-image is now first-class: PhotosPicker uses
    /// `maxSelectionCount: 4`, the camera contributes one image per
    /// shutter tap, and a chosen video lands here as 1-4 JPEG-encoded
    /// keyframes (extracted on-device by `KeyframeExtractor`). On send,
    /// `sendMessage()` reads + clears this array so the next user turn
    /// starts fresh. Daemon's `chat.send` already accepts `images: []`
    /// of any length and threads them to `runtime.query({ media })` per
    /// the H3 audit-closure media-threading path.
    @Published var attachedImagesData: [Data] = []
    /// Round 63 turn-25 — surface for any error the composer surfaces
    /// from camera / keyframe extraction. ChatView renders it as an
    /// alert; the existing `errorMessage` channel is reserved for
    /// streaming/RPC failures so we don't conflate the two.
    @Published var attachmentError: String?

    let conversationId: UUID

    private let appState: AppState
    private let connectionManager: ConnectionManager
    private let onDeviceModelService: OnDeviceModelService
    private let streamHandler = StreamHandler()
    private let offlineQueue = OfflineQueueService()
    private var cancellables = Set<AnyCancellable>()
    private var activeEpisodeIds: [UUID: String] = [:]

    // S4-25: OnDeviceModelService is injected so every ChatViewModel shares the
    // process-wide singleton instead of allocating a fresh one per conversation.
    // Default-arg preserves existing callers; explicit injection is used from
    // ChatView which reads the environment singleton.
    init(
        conversationId: UUID,
        appState: AppState,
        connectionManager: ConnectionManager,
        onDeviceModelService: OnDeviceModelService
    ) {
        self.conversationId = conversationId
        self.appState = appState
        self.connectionManager = connectionManager
        self.onDeviceModelService = onDeviceModelService

        // Subscribe to streaming events, filtering by conversation ID
        connectionManager.rpcClient.subscribe("stream.text") { [weak self] event in
            Task { @MainActor [weak self] in
                guard let self, self.matchesConversation(event) else { return }
                self.streamHandler.handleEvent(event)
            }
        }
        connectionManager.rpcClient.subscribe("stream.done") { [weak self] event in
            Task { @MainActor [weak self] in
                guard let self, self.matchesConversation(event) else { return }
                self.streamHandler.handleEvent(event)
            }
        }
        connectionManager.rpcClient.subscribe("stream.error") { [weak self] event in
            Task { @MainActor [weak self] in
                guard let self, self.matchesConversation(event) else { return }
                self.streamHandler.handleEvent(event)
            }
        }
        connectionManager.rpcClient.subscribe("stream.tool_use") { [weak self] event in
            Task { @MainActor [weak self] in
                guard let self, self.matchesConversation(event) else { return }
                self.streamHandler.handleEvent(event)
            }
        }
        connectionManager.rpcClient.subscribe("stream.artifact") { [weak self] event in
            Task { @MainActor [weak self] in
                guard let self, self.matchesConversation(event) else { return }
                self.streamHandler.handleEvent(event)
            }
        }

        // When connection is restored, flush the offline queue
        connectionManager.$isConnected
            .dropFirst()
            .filter { $0 }
            .sink { [weak self] _ in
                guard let self else { return }
                Task { @MainActor in
                    await self.flushOfflineQueue()
                }
            }
            .store(in: &cancellables)
    }

    /// Check if a stream event belongs to this conversation.
    private func matchesConversation(_ event: RPCEvent) -> Bool {
        guard case .object(let obj) = event.params,
              let eventConvId = obj["conversationId"]?.stringValue else {
            // If no conversationId in the event, accept it (backward compat)
            return true
        }
        return eventConvId == conversationId.uuidString
    }

    var conversation: Conversation? {
        appState.conversations.first { $0.id == conversationId }
    }

    var messages: [Message] {
        conversation?.messages ?? []
    }

    private func nonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else { return nil }
        return trimmed
    }

    private var requestProvider: String? {
        nonEmpty(conversation?.provider) ?? nonEmpty(appState.currentProvider)
    }

    private var requestModel: String? {
        nonEmpty(conversation?.model) ?? nonEmpty(appState.currentModel)
    }

    // MARK: - Send Message

    func sendMessage() {
        let text = inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isStreaming else { return }

        HapticService.shared.trigger(.messageSent)

        // Add user message
        let userMessage = Message(role: .user, content: text)
        appState.updateConversation(conversationId) { conv in
            conv.messages.append(userMessage)
            conv.updatedAt = .now
        }

        inputText = ""

        isStreaming = true
        streamingText = ""
        errorMessage = nil

        // Add placeholder assistant message
        let assistantId = UUID()
        let placeholder = Message(
            id: assistantId,
            role: .assistant,
            content: "",
            provider: requestProvider,
            model: requestModel,
            isStreaming: true
        )
        appState.updateConversation(conversationId) { conv in
            conv.messages.append(placeholder)
        }

        // Send via RPC
        Task {
            let imagesToSend: [Data] = attachedImagesData
            attachedImagesData = []

            guard await connectionManager.ensureConnectedForRequest() else {
                await completeWithoutDaemon(text: text, assistantId: assistantId)
                return
            }

            do {
                await beginChatEpisode(prompt: text, assistantId: assistantId)

                streamHandler.startStream(
                    onText: { [weak self] chunk in
                        guard let self else { return }
                        self.streamingText += chunk
                        let snapshot = self.streamingText
                        // S4-22: debounced so a fast stream produces ~3
                        // publishes/sec rather than one per token. Each
                        // closure captures the latest `streamingText`
                        // snapshot so replay order is deterministic.
                        self.appState.updateConversationDebounced(self.conversationId) { conv in
                            if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                                conv.messages[idx].content = snapshot
                            }
                        }
                    },
                    onComplete: { [weak self] tokens, cost in
                        guard let self else { return }
                        // Flush any in-flight debounced text so the final
                        // content is committed before we apply completion
                        // metadata — otherwise the in-flight window could
                        // fire after our terminal write and clobber it.
                        self.appState.flushPendingConversationUpdates(id: self.conversationId)
                        let completedProvider = self.nonEmpty(self.streamHandler.provider)
                        let completedModel = self.nonEmpty(self.streamHandler.model)
                        self.appState.updateConversation(self.conversationId) { conv in
                            if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                                conv.messages[idx].isStreaming = false
                                conv.messages[idx].tokensUsed = tokens
                                conv.messages[idx].cost = cost
                                conv.messages[idx].artifacts = self.streamHandler.artifacts
                                if let provider = completedProvider {
                                    conv.messages[idx].provider = provider
                                    conv.provider = provider
                                }
                                if let model = completedModel {
                                    conv.messages[idx].model = model
                                    conv.model = model
                                }
                            }
                            conv.cost += cost
                            conv.updatedAt = .now
                        }
                        if let completedProvider {
                            self.appState.currentProvider = completedProvider
                        }
                        if let completedModel {
                            self.appState.currentModel = completedModel
                        }
                        self.isStreaming = false
                        Task {
                            await self.extractMem0Facts(
                                userMessage: text,
                                assistantMessage: self.streamingText,
                                sourceTurn: self.messages.count
                            )
                            await self.finishChatEpisode(
                                assistantId: assistantId,
                                outcome: "success",
                                description: "Assistant response completed.",
                                tokensUsed: tokens,
                                cost: cost
                            )
                        }
                        HapticService.shared.trigger(.responseComplete)
                        // V9 T14.4 — well-hum on a completed assistant turn.
                        // Pairs with the existing `responseComplete` haptic so
                        // the end-of-turn moment has a tactile + audio
                        // signature.
                        if #available(iOS 16.0, *) {
                            WotannStingService.shared.playTaskComplete()
                        }
                    },
                    onError: { [weak self] error in
                        guard let self else { return }
                        self.appState.flushPendingConversationUpdates(id: self.conversationId)
                        self.errorMessage = error
                        self.isStreaming = false
                        Task {
                            await self.finishChatEpisode(
                                assistantId: assistantId,
                                outcome: "failure",
                                description: "Assistant response failed: \(error)"
                            )
                        }
                        let artifacts = self.streamHandler.artifacts
                        self.appState.updateConversation(self.conversationId) { conv in
                            if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                                conv.messages[idx].artifacts = artifacts
                                conv.messages[idx].content = error
                                conv.messages[idx].isStreaming = false
                            }
                        }
                        HapticService.shared.trigger(.error)
                        if #available(iOS 16.0, *) {
                            WotannStingService.shared.playError()
                        }
                    },
                    onArtifacts: { [weak self] artifacts in
                        guard let self else { return }
                        self.appState.updateConversation(self.conversationId) { conv in
                            if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                                conv.messages[idx].artifacts = artifacts
                            }
                        }
                    }
                )

                try await sendTurnToDaemon(text: text, images: imagesToSend)
                // V9 T14.3 — Siri suggestion donation. Donate the
                // intent AFTER the successful send so Siri only
                // surfaces flows that actually completed. Failures
                // skip donation, which keeps the suggestion ranking
                // honest.
                IntentDonationService.shared.donateAsk(prompt: text)
            } catch {
                var finalError = error
                if await connectionManager.recoverFromUnauthorized(error) {
                    do {
                        try await sendTurnToDaemon(text: text, images: imagesToSend)
                        IntentDonationService.shared.donateAsk(prompt: text)
                        return
                    } catch {
                        finalError = error
                    }
                }

                if isTransportUnavailable(finalError) {
                    await completeWithoutDaemon(text: text, assistantId: assistantId)
                    return
                }

                // If send fails, update the placeholder with error
                appState.updateConversation(conversationId) { conv in
                    if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                        conv.messages[idx].content = "Failed to send: \(finalError.localizedDescription)"
                        conv.messages[idx].isStreaming = false
                    }
                }
                isStreaming = false
                errorMessage = finalError.localizedDescription
                HapticService.shared.trigger(.error)
                if #available(iOS 16.0, *) {
                    WotannStingService.shared.playError()
                }
            }
        }
    }

    private func completeWithoutDaemon(text: String, assistantId: UUID) async {
        let enableOnDevice = UserDefaults.standard.bool(forKey: "enableOnDeviceInference")
        if enableOnDevice {
            let activeOnDeviceModel = onDeviceModelService.activeModelId
            appState.updateConversation(conversationId) { conv in
                if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                    conv.messages[idx].provider = "on-device"
                    conv.messages[idx].model = activeOnDeviceModel
                    conv.messages[idx].isStreaming = true
                }
            }

            let result = await onDeviceModelService.generate(
                prompt: text,
                enableOnDeviceInference: true
            )
            appState.updateConversation(conversationId) { conv in
                if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                    conv.messages[idx] = Message(
                        id: assistantId,
                        role: .assistant,
                        content: result,
                        provider: "on-device",
                        model: activeOnDeviceModel,
                        isStreaming: false
                    )
                }
            }
            isStreaming = false
            HapticService.shared.trigger(.responseComplete)
            IntentDonationService.shared.donateAsk(prompt: text)
        } else {
            offlineQueue.enqueue(prompt: text, provider: requestProvider)
            connectionManager.markQueued()
            appState.updateConversation(conversationId) { conv in
                if let idx = conv.messages.firstIndex(where: { $0.id == assistantId }) {
                    conv.messages[idx].content = "Queued for sending when the engine reconnects."
                    conv.messages[idx].isStreaming = false
                }
            }
            isStreaming = false
        }
    }

    private func isTransportUnavailable(_ error: Error) -> Bool {
        if error is WebSocketError {
            return true
        }
        let message = error.localizedDescription.lowercased()
        return message.contains("not connected") ||
            message.contains("timed out") ||
            message.contains("network connection") ||
            message.contains("cannot connect") ||
            message.contains("offline") ||
            message.contains("disconnected")
    }

    private func sendTurnToDaemon(text: String, images: [Data]) async throws {
        // Round 63 turn-25 — multimodal send (multi-image, camera,
        // video keyframes all funnel through `attachedImagesData` before
        // this call). Daemon's chat.send validates + converts each entry
        // to VisionInput via fromBuffer + threads them to runtime.query.
        if images.isEmpty {
            _ = try await connectionManager.rpcClient.sendMessage(
                conversationId: conversationId,
                prompt: text,
                provider: requestProvider,
                model: requestModel
            )
        } else {
            _ = try await connectionManager.rpcClient.sendMessage(
                conversationId: conversationId,
                prompt: text,
                images: images,
                provider: requestProvider,
                model: requestModel
            )
        }
    }

    private func beginChatEpisode(prompt: String, assistantId: UUID) async {
        do {
            let title = String(prompt.prefix(80))
            let id = try await connectionManager.rpcClient.startEpisode(
                title: title.isEmpty ? "Chat turn" : title,
                taskDescription: prompt
            )
            activeEpisodeIds[assistantId] = id
            try await connectionManager.rpcClient.recordEpisodeEvent(
                episodeId: id,
                type: "start",
                description: "User sent a chat turn from iOS."
            )
        } catch {
            surfaceAuxiliaryError("Episode tracking unavailable: \(error.localizedDescription)")
        }
    }

    private func finishChatEpisode(
        assistantId: UUID,
        outcome: String,
        description: String,
        tokensUsed: Int? = nil,
        cost: Double? = nil
    ) async {
        guard let episodeId = activeEpisodeIds.removeValue(forKey: assistantId) else { return }
        do {
            try await connectionManager.rpcClient.recordEpisodeEvent(
                episodeId: episodeId,
                type: outcome == "success" ? "complete" : "error",
                description: description,
                tokensUsed: tokensUsed,
                cost: cost
            )
            _ = try await connectionManager.rpcClient.completeEpisode(id: episodeId, outcome: outcome)
        } catch {
            surfaceAuxiliaryError("Episode tracking failed: \(error.localizedDescription)")
        }
    }

    private func extractMem0Facts(
        userMessage: String,
        assistantMessage: String,
        sourceTurn: Int
    ) async {
        guard !assistantMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return
        }
        do {
            _ = try await connectionManager.rpcClient.mem0Extract(
                userMessage: userMessage,
                assistantMessage: assistantMessage,
                sourceTurn: sourceTurn
            )
        } catch {
            surfaceAuxiliaryError("Memory extraction failed: \(error.localizedDescription)")
        }
    }

    private func surfaceAuxiliaryError(_ message: String) {
        if errorMessage == nil {
            errorMessage = message
        }
    }

    // MARK: - Enhance

    func enhancePrompt() {
        let text = inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }

        isEnhancing = true
        HapticService.shared.trigger(.buttonTap)
        // V9 T14.4 — Enhance is a brand-voice button: it invokes the
        // WOTANN prompt-improver. Rune-tap pairs with the buttonTap
        // haptic so the action has a cued, deliberate feel.
        if #available(iOS 16.0, *) {
            WotannStingService.shared.playRuneTap()
        }

        Task {
            do {
                let response = try await connectionManager.rpcClient.send("enhance", params: [
                    "prompt": .string(text),
                    "style": .string("detailed"),
                ])

                // Try to parse structured response with improvements
                if let obj = response.result?.objectValue {
                    enhancedText = obj["enhanced"]?.stringValue ?? obj["text"]?.stringValue ?? text
                    if let improvementsArray = obj["improvements"]?.arrayValue {
                        enhanceImprovements = improvementsArray.compactMap { $0.stringValue }
                    } else {
                        enhanceImprovements = ["Improved clarity", "Added specificity", "Better structure"]
                    }
                } else {
                    // Fallback: result is a plain string
                    enhancedText = response.result?.stringValue ?? text
                    enhanceImprovements = ["Improved clarity", "Added specificity", "Better structure"]
                }
                showEnhanceSheet = true
            } catch {
                errorMessage = "Enhancement failed"
            }
            isEnhancing = false
        }
    }

    func acceptEnhancement() {
        inputText = enhancedText
        showEnhanceSheet = false
        HapticService.shared.trigger(.enhanceComplete)
    }

    // MARK: - Clear Chat

    func clearChat() {
        appState.updateConversation(conversationId) { conv in
            conv.messages = []
            conv.updatedAt = .now
        }
    }

    // MARK: - Star Toggle

    func toggleStar() {
        appState.updateConversation(conversationId) { $0.isStarred.toggle() }
    }

    // MARK: - Regenerate

    func regenerateMessage(id: UUID) {
        guard let conv = conversation,
              let msgIndex = conv.messages.firstIndex(where: { $0.id == id }),
              conv.messages[msgIndex].role == .assistant else { return }

        // Find the preceding user message to re-send
        let preceding = conv.messages[..<msgIndex].reversed()
        guard let userMessage = preceding.first(where: { $0.role == .user }) else { return }

        // Remove the old assistant message
        appState.updateConversation(conversationId) { conv in
            conv.messages.removeAll { $0.id == id }
        }

        // Re-send the user's prompt
        inputText = userMessage.content
        sendMessage()
    }

    // MARK: - Delete Message

    func deleteMessage(id: UUID) {
        appState.updateConversation(conversationId) { conv in
            conv.messages.removeAll { $0.id == id }
            conv.updatedAt = .now
        }
    }

    // MARK: - Cancel

    func cancelStreaming() {
        streamHandler.cancelStream()
        isStreaming = false
    }

    // MARK: - Offline Queue

    /// Flush any queued messages through the RPC client now that we are connected.
    private func flushOfflineQueue() async {
        await offlineQueue.executeAll { [weak self] prompt in
            guard let self else { return }
            _ = try await self.connectionManager.rpcClient.sendMessage(
                conversationId: self.conversationId,
                prompt: prompt
            )
            // V9 T14.3 — Siri suggestion donation for queued sends
            // that finally make it through after a reconnect. The
            // donation reflects the user's actual intent at the
            // moment of original capture, not the reconnect time.
            IntentDonationService.shared.donateAsk(prompt: prompt)
        }
    }
}

import Foundation
import Observation

// MARK: - StreamHandler
//
// V9 T14.3 — Migrated from `ObservableObject` + `@Published` to the iOS 17
// `@Observable` macro. `StreamHandler` is held privately by `ChatViewModel`
// (never injected into SwiftUI as an environment object) so the migration is
// strictly internal — no consumer-side changes required. Per-property
// observation under `@Observable` keeps streaming-text invalidations from
// triggering an artifacts-list re-render and vice versa.

/// Handles real-time streaming events from the desktop.
/// Parses incremental text chunks, tool use events, and completion signals.
@MainActor
@Observable
final class StreamHandler {
    var currentText = ""
    var isStreaming = false
    var artifacts: [Artifact] = []
    var provider: String?
    var model: String?

    @ObservationIgnored
    private var onTextChunk: ((String) -> Void)?
    @ObservationIgnored
    private var onComplete: ((Int, Double) -> Void)?
    @ObservationIgnored
    private var onError: ((String) -> Void)?
    @ObservationIgnored
    private var onArtifacts: (([Artifact]) -> Void)?
    @ObservationIgnored
    private var toolStartedAt: [UUID: Date] = [:]

    func startStream(
        onText: @escaping (String) -> Void,
        onComplete: @escaping (Int, Double) -> Void,
        onError: @escaping (String) -> Void,
        onArtifacts: @escaping ([Artifact]) -> Void
    ) {
        isStreaming = true
        currentText = ""
        artifacts = []
        toolStartedAt = [:]
        provider = nil
        model = nil
        self.onTextChunk = onText
        self.onComplete = onComplete
        self.onError = onError
        self.onArtifacts = onArtifacts
    }

    func handleEvent(_ event: RPCEvent) {
        guard let params = event.params else { return }
        if case .object(let obj) = params {
            if let provider = obj["provider"]?.stringValue, !provider.isEmpty {
                self.provider = provider
            }
            if let model = obj["model"]?.stringValue, !model.isEmpty {
                self.model = model
            }
        }

        switch event.method {
        case "stream.text":
            if case .string(let chunk) = params {
                currentText += chunk
                onTextChunk?(chunk)
            } else if case .object(let obj) = params,
                      let text = obj["text"]?.stringValue ?? obj["content"]?.stringValue {
                currentText += text
                onTextChunk?(text)
            }

        case "stream.tool_use":
            if case .object(let obj) = params,
               let name = obj["name"]?.stringValue ?? obj["toolName"]?.stringValue {
                let call = ToolCallDisplay(
                    name: name,
                    durationSeconds: 0,
                    argsJSON: toolArgsJSON(from: obj),
                    status: .running
                )
                let artifact = Artifact(type: .toolCall, content: call.encodedContent(), title: "Tool: \(name)")
                toolStartedAt[artifact.id] = .now
                artifacts.append(artifact)
                onArtifacts?(artifacts)
            }

        case "stream.artifact":
            if let data = try? JSONEncoder().encode(params),
               let artifact = try? JSONDecoder().decode(Artifact.self, from: data) {
                artifacts.append(artifact)
                onArtifacts?(artifacts)
            }

        case "stream.done":
            var tokens = 0
            var cost = 0.0
            if case .object(let obj) = params {
                tokens = obj["tokensUsed"]?.intValue ?? 0
                cost = obj["cost"]?.doubleValue ?? obj["costUsd"]?.doubleValue ?? 0
            }
            isStreaming = false
            finishRunningToolCalls(status: .success)
            onComplete?(tokens, cost)
            cleanup()

        case "stream.error":
            let message: String
            if case .string(let s) = params {
                message = s
            } else if case .object(let obj) = params {
                message = obj["message"]?.stringValue ?? obj["content"]?.stringValue ?? "Unknown error"
            } else {
                message = "Unknown streaming error"
            }
            isStreaming = false
            finishRunningToolCalls(status: .failed, errorMessage: message)
            onError?(message)
            cleanup()

        default:
            break
        }
    }

    func cancelStream() {
        isStreaming = false
        cleanup()
    }

    private func cleanup() {
        onTextChunk = nil
        onComplete = nil
        onError = nil
        onArtifacts = nil
        toolStartedAt = [:]
    }

    private func finishRunningToolCalls(
        status: ToolCallDisplay.Status,
        errorMessage: String? = nil
    ) {
        var changed = false
        artifacts = artifacts.map { artifact in
            guard let call = ToolCallDisplay.decode(from: artifact),
                  call.status == .running else { return artifact }
            changed = true
            let duration = Date().timeIntervalSince(toolStartedAt[artifact.id] ?? .now)
            let updated = call.replacing(
                durationSeconds: max(0, duration),
                errorMessage: errorMessage,
                status: status
            )
            return Artifact(
                id: artifact.id,
                type: artifact.type,
                content: updated.encodedContent(),
                language: artifact.language,
                title: artifact.title
            )
        }
        if changed {
            onArtifacts?(artifacts)
        }
    }

    private func toolArgsJSON(from obj: [String: RPCValue]) -> String? {
        if let toolInput = obj["toolInput"] ?? obj["input"] {
            return jsonString(for: toolInput)
        }
        return obj["content"]?.stringValue
    }

    private func jsonString(for value: RPCValue) -> String? {
        if let string = value.stringValue {
            return string
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(value),
              let string = String(data: data, encoding: .utf8) else {
            return nil
        }
        return string
    }
}

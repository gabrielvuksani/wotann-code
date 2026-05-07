import Foundation

// MARK: - Conversation

/// A conversation synced from the desktop WOTANN instance.
///
/// S4-15: conversation identifiers are always Swift `UUID()` values. Incoming
/// RPC payloads sometimes carry non-UUID string ids (e.g. server-generated
/// `"conv-<timestamp>"`), which RPCClient normalises through `stableUUID` so
/// the native-side model never leaks an ad-hoc string format. Callers that
/// need to construct a conversation client-side rely on the default UUID
/// initializer — do NOT pass through arbitrary strings.
struct Conversation: Identifiable, Codable, Hashable {
    let id: UUID
    var title: String
    var messages: [Message]
    var provider: String
    var model: String
    var isIncognito: Bool
    var isStarred: Bool
    var isArchived: Bool
    var cost: Double
    let createdAt: Date
    var updatedAt: Date

    var preview: String {
        messages.last?.content.prefix(120).description ?? ""
    }

    var messageCount: Int { messages.count }

    init(
        id: UUID = UUID(),
        title: String,
        messages: [Message] = [],
        // Provider neutrality fix: empty default — caller must supply or
        // daemon resolves from session. No anthropic / claude-opus-4-6 bias.
        provider: String = "",
        model: String = "",
        isIncognito: Bool = false,
        isStarred: Bool = false,
        isArchived: Bool = false,
        cost: Double = 0,
        createdAt: Date = .now,
        updatedAt: Date = .now
    ) {
        self.id = id
        self.title = title
        self.messages = messages
        self.provider = provider
        self.model = model
        self.isIncognito = isIncognito
        self.isStarred = isStarred
        self.isArchived = isArchived
        self.cost = cost
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

// MARK: - Message

/// A single message in a conversation.
struct Message: Identifiable, Codable, Hashable {
    let id: UUID
    let role: MessageRole
    var content: String
    var provider: String?
    var model: String?
    var tokensUsed: Int?
    var cost: Double?
    let timestamp: Date
    var artifacts: [Artifact]
    var isStreaming: Bool

    init(
        id: UUID = UUID(),
        role: MessageRole,
        content: String,
        provider: String? = nil,
        model: String? = nil,
        tokensUsed: Int? = nil,
        cost: Double? = nil,
        timestamp: Date = .now,
        artifacts: [Artifact] = [],
        isStreaming: Bool = false
    ) {
        self.id = id
        self.role = role
        self.content = content
        self.provider = provider
        self.model = model
        self.tokensUsed = tokensUsed
        self.cost = cost
        self.timestamp = timestamp
        self.artifacts = artifacts
        self.isStreaming = isStreaming
    }
}

// MARK: - MessageRole

enum MessageRole: String, Codable, Hashable {
    case user
    case assistant
    case system
}

// MARK: - Artifact

/// An inline artifact embedded within a message (code, diff, diagram, etc).
struct Artifact: Identifiable, Codable, Hashable {
    let id: UUID
    let type: ArtifactType
    var content: String
    var language: String?
    var title: String?

    init(
        id: UUID = UUID(),
        type: ArtifactType,
        content: String,
        language: String? = nil,
        title: String? = nil
    ) {
        self.id = id
        self.type = type
        self.content = content
        self.language = language
        self.title = title
    }
}

enum ArtifactType: String, Codable, Hashable {
    case code
    case diff
    case diagram
    case table
    case chart
    case document
    case toolCall
}

/// Immutable display data for a single tool call, stored inside a
/// `.toolCall` artifact's JSON content so old Message payloads keep decoding.
struct ToolCallDisplay: Identifiable, Codable, Hashable {
    let id: UUID
    let name: String
    let durationSeconds: Double
    let argsJSON: String?
    let resultJSON: String?
    let errorMessage: String?
    let status: Status

    enum Status: String, Codable, Hashable {
        case running
        case success
        case failed
    }

    init(
        id: UUID = UUID(),
        name: String,
        durationSeconds: Double,
        argsJSON: String? = nil,
        resultJSON: String? = nil,
        errorMessage: String? = nil,
        status: Status = .success
    ) {
        self.id = id
        self.name = name
        self.durationSeconds = durationSeconds
        self.argsJSON = argsJSON
        self.resultJSON = resultJSON
        self.errorMessage = errorMessage
        self.status = status
    }

    func replacing(
        durationSeconds: Double? = nil,
        resultJSON: String? = nil,
        errorMessage: String? = nil,
        status: Status? = nil
    ) -> ToolCallDisplay {
        ToolCallDisplay(
            id: id,
            name: name,
            durationSeconds: durationSeconds ?? self.durationSeconds,
            argsJSON: argsJSON,
            resultJSON: resultJSON ?? self.resultJSON,
            errorMessage: errorMessage ?? self.errorMessage,
            status: status ?? self.status
        )
    }

    static func decode(from artifact: Artifact) -> ToolCallDisplay? {
        guard artifact.type == .toolCall,
              let data = artifact.content.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(ToolCallDisplay.self, from: data)
    }

    func encodedContent() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(self),
              let string = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return string
    }
}

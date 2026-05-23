import Foundation
import Combine
import os.log

// MARK: - EpisodesService
//
// Cross-surface bridge to the WOTANN daemon's `episodes.*` RPCs. The
// EpisodicMemory feature (src/memory/episodic-memory.ts) was previously
// confirmed (memory #12240) to have ZERO user-facing surface. This service
// closes the iOS half of that gap.
//
// Wire surface (verified against src/daemon/kairos-rpc.ts
// `registerEpisodesHandlers`):
//
//   episodes.list      { limit?, outcome? }       → { episodes: EpisodeSummary[] }
//   episodes.get       { id }                     → { episode: Episode | null }
//   episodes.recall    { keyword, hops? }         → { episodes: RecallResult[] }
//   episodes.patterns  { outcome?, minOccurrences? } → { patterns: Pattern[] }
//
// Each method returns ISO 8601 timestamps so the iOS layer can decode
// directly into `Date` via `JSONDecoder.dateDecodingStrategy = .iso8601`.
//
// QUALITY BARS
// - #6 (honest stubs): every RPC failure surfaces via `errorMessage`; never
//   silently zeroes the cached list.
// - #7 (per-session state): the service is instantiated per view mount via
//   `@State`. No `.shared` singleton — two concurrent EpisodesView mounts
//   each hold their own cache.
// - #19 (zombie-free): every public method has a test in
//   ios/Tests/EpisodesServiceTests.swift AND a caller in EpisodesView /
//   EpisodeDetailView.

@MainActor
@Observable
final class EpisodesService {
    // MARK: - Observable state

    /// Cached episode summaries, newest-first.
    private(set) var episodes: [EpisodeSummary] = []

    /// Most recently fetched full episode (set by `loadDetail`).
    private(set) var detail: EpisodeFull?

    /// Aggregated patterns from `patterns()`.
    private(set) var patterns: [EpisodePattern] = []

    /// Whether a network call is in flight (drives spinners).
    private(set) var isRefreshing: Bool = false

    /// Surfaced error from the last failed RPC; cleared on success.
    var errorMessage: String?

    // MARK: - Wiring

    @ObservationIgnored
    private var rpcClient: RPCClient?

    private static let log = Logger(subsystem: "com.wotann.ios", category: "Episodes")

    // MARK: - Configure

    /// Bind to a live RPC client. Idempotent — safe to call on every
    /// `.task` modifier invocation.
    func configure(rpcClient: RPCClient) {
        self.rpcClient = rpcClient
    }

    // MARK: - List

    /// Pull the latest episode summaries. Replaces the cache atomically;
    /// errors surface via `errorMessage`.
    func refresh(outcome: EpisodeOutcome? = nil, limit: Int = 30) async {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return
        }
        isRefreshing = true
        defer { isRefreshing = false }

        var params: [String: RPCValue] = ["limit": .int(limit)]
        if let outcome {
            params["outcome"] = .string(outcome.rawValue)
        }

        do {
            let response = try await rpcClient.send("episodes.list", params: params)
            let array = response.result?.objectValue?["episodes"]?.arrayValue ?? []
            let parsed = array.compactMap { EpisodeSummary(rpcValue: $0) }
            // Immutable replace — new array reference for SwiftUI diffing.
            self.episodes = parsed
            self.errorMessage = nil
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Could not load episodes: \(msg)"
            Self.log.error("episodes.list failed: \(msg, privacy: .public)")
        }
    }

    // MARK: - Get

    /// Load the full Episode for a given id; result lands in `detail`.
    func loadDetail(id: String) async {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return
        }
        do {
            let response = try await rpcClient.send("episodes.get", params: [
                "id": .string(id),
            ])
            guard let obj = response.result?.objectValue?["episode"]?.objectValue else {
                self.detail = nil
                return
            }
            self.detail = EpisodeFull(rpcObject: obj)
            self.errorMessage = nil
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Could not load episode: \(msg)"
            Self.log.error("episodes.get failed: \(msg, privacy: .public)")
        }
    }

    // MARK: - Recall

    /// Multi-hop recall through shared tags.
    func recall(keyword: String, hops: Int = 2) async -> [EpisodeSummary] {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return []
        }
        do {
            let response = try await rpcClient.send("episodes.recall", params: [
                "keyword": .string(keyword),
                "hops": .int(hops),
            ])
            let array = response.result?.objectValue?["episodes"]?.arrayValue ?? []
            // Each entry is { episode, hop, sharedTags }. We surface the
            // EpisodeSummary, sorted by hop ascending so seeds come first.
            let parsed = array
                .compactMap { entry -> (Int, EpisodeSummary)? in
                    guard let obj = entry.objectValue,
                          let ep = obj["episode"]?.objectValue.flatMap(EpisodeSummary.init(rpcObject:))
                    else { return nil }
                    let hop = obj["hop"]?.intValue ?? 0
                    return (hop, ep)
                }
                .sorted { $0.0 < $1.0 }
                .map { $0.1 }
            self.errorMessage = nil
            return parsed
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Recall failed: \(msg)"
            Self.log.error("episodes.recall failed: \(msg, privacy: .public)")
            return []
        }
    }

    // MARK: - Patterns

    func loadPatterns(outcome: EpisodeOutcome? = nil, minOccurrences: Int = 2) async {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return
        }
        var params: [String: RPCValue] = ["minOccurrences": .int(minOccurrences)]
        if let outcome {
            params["outcome"] = .string(outcome.rawValue)
        }
        do {
            let response = try await rpcClient.send("episodes.patterns", params: params)
            let array = response.result?.objectValue?["patterns"]?.arrayValue ?? []
            self.patterns = array.compactMap { EpisodePattern(rpcValue: $0) }
            self.errorMessage = nil
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Patterns lookup failed: \(msg)"
            Self.log.error("episodes.patterns failed: \(msg, privacy: .public)")
        }
    }

    // MARK: - Lifecycle

    func start(title: String, taskDescription: String) async -> String? {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return nil
        }
        do {
            let id = try await rpcClient.startEpisode(title: title, taskDescription: taskDescription)
            errorMessage = nil
            return id
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Could not start episode: \(msg)"
            Self.log.error("episodes.start failed: \(msg, privacy: .public)")
            return nil
        }
    }

    @discardableResult
    func recordEvent(
        episodeId: String,
        type: String,
        description: String,
        file: String? = nil,
        tokensUsed: Int? = nil,
        cost: Double? = nil
    ) async -> Bool {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return false
        }
        do {
            try await rpcClient.recordEpisodeEvent(
                episodeId: episodeId,
                type: type,
                description: description,
                file: file,
                tokensUsed: tokensUsed,
                cost: cost
            )
            errorMessage = nil
            return true
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Could not record episode event: \(msg)"
            Self.log.error("episodes.recordEvent failed: \(msg, privacy: .public)")
            return false
        }
    }

    func complete(id: String, outcome: EpisodeOutcome) async -> EpisodeFull? {
        guard let rpcClient else {
            errorMessage = "RPC client not configured."
            return nil
        }
        do {
            guard let object = try await rpcClient.completeEpisode(id: id, outcome: outcome.rawValue) else {
                detail = nil
                return nil
            }
            let completed = EpisodeFull(rpcObject: object)
            detail = completed
            errorMessage = nil
            return completed
        } catch {
            let msg = error.localizedDescription
            errorMessage = "Could not complete episode: \(msg)"
            Self.log.error("episodes.complete failed: \(msg, privacy: .public)")
            return nil
        }
    }
}

// MARK: - Models

/// Outcome categories matching the daemon's Episode["outcome"] union.
enum EpisodeOutcome: String, CaseIterable, Codable, Hashable {
    case success
    case failure
    case partial
    case abandoned
    case inProgress = "in-progress"

    var label: String {
        switch self {
        case .success:    return "Success"
        case .failure:    return "Failure"
        case .partial:    return "Partial"
        case .abandoned:  return "Abandoned"
        case .inProgress: return "Running"
        }
    }
}

/// Summary row — what `episodes.list` returns per episode.
struct EpisodeSummary: Identifiable, Equatable, Hashable {
    let id: String
    let title: String
    let outcome: EpisodeOutcome
    let startedAt: Date
    let durationMs: Int
    let eventCount: Int
    let cost: Double
    let tags: [String]

    /// Decode from the RPC envelope `{ episodes: [...] }`.
    init?(rpcValue: RPCValue) {
        guard let obj = rpcValue.objectValue else { return nil }
        self.init(rpcObject: obj)
    }

    init?(rpcObject obj: [String: RPCValue]) {
        guard let id = obj["id"]?.stringValue,
              let title = obj["title"]?.stringValue,
              let outcomeRaw = obj["outcome"]?.stringValue,
              let outcome = EpisodeOutcome(rawValue: outcomeRaw),
              let startedISO = obj["startedAt"]?.stringValue,
              let startedAt = ISO8601DateFormatter().date(from: startedISO)
        else { return nil }
        self.id = id
        self.title = title
        self.outcome = outcome
        self.startedAt = startedAt
        self.durationMs = obj["durationMs"]?.intValue ?? 0
        self.eventCount = obj["eventCount"]?.intValue ?? 0
        self.cost = obj["cost"]?.doubleValue ?? Double(obj["cost"]?.intValue ?? 0)
        self.tags = obj["tags"]?.arrayValue?.compactMap { $0.stringValue } ?? []
    }
}

/// Full Episode shape — what `episodes.get` returns.
struct EpisodeFull: Identifiable, Equatable, Hashable {
    let id: String
    let title: String
    let taskDescription: String
    let startedAt: Date
    let completedAt: Date?
    let outcome: EpisodeOutcome
    let events: [EpisodeEvent]
    let filesModified: [String]
    let totalTokensUsed: Int
    let totalCost: Double
    let provider: String
    let model: String
    let strategies: [String]
    let errorsEncountered: [String]
    let lessonsLearned: [String]
    let tags: [String]

    init?(rpcObject obj: [String: RPCValue]) {
        guard let id = obj["id"]?.stringValue,
              let title = obj["title"]?.stringValue,
              let outcomeRaw = obj["outcome"]?.stringValue,
              let outcome = EpisodeOutcome(rawValue: outcomeRaw),
              let startedISO = obj["startedAt"]?.stringValue,
              let startedAt = ISO8601DateFormatter().date(from: startedISO)
        else { return nil }
        self.id = id
        self.title = title
        self.taskDescription = obj["taskDescription"]?.stringValue ?? title
        self.startedAt = startedAt
        if let completedISO = obj["completedAt"]?.stringValue {
            self.completedAt = ISO8601DateFormatter().date(from: completedISO)
        } else {
            self.completedAt = nil
        }
        self.outcome = outcome
        self.events = obj["events"]?.arrayValue?.compactMap { EpisodeEvent(rpcValue: $0) } ?? []
        self.filesModified = obj["filesModified"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        self.totalTokensUsed = obj["totalTokensUsed"]?.intValue ?? 0
        self.totalCost = obj["totalCost"]?.doubleValue ?? Double(obj["totalCost"]?.intValue ?? 0)
        self.provider = obj["provider"]?.stringValue ?? "unknown"
        self.model = obj["model"]?.stringValue ?? "unknown"
        self.strategies = obj["strategies"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        self.errorsEncountered = obj["errorsEncountered"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        self.lessonsLearned = obj["lessonsLearned"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        self.tags = obj["tags"]?.arrayValue?.compactMap { $0.stringValue } ?? []
    }
}

/// One event in an Episode's timeline.
struct EpisodeEvent: Identifiable, Equatable, Hashable {
    let id: String
    let timestamp: Date
    let type: String
    let description: String
    let file: String?
    let tokensUsed: Int?
    let cost: Double?

    init?(rpcValue: RPCValue) {
        guard let obj = rpcValue.objectValue,
              let timestampISO = obj["timestamp"]?.stringValue,
              let timestamp = ISO8601DateFormatter().date(from: timestampISO),
              let type = obj["type"]?.stringValue,
              let description = obj["description"]?.stringValue
        else { return nil }
        // Use timestamp + type as a stable id for SwiftUI ForEach.
        self.id = "\(timestampISO):\(type)"
        self.timestamp = timestamp
        self.type = type
        self.description = description
        self.file = obj["file"]?.stringValue
        self.tokensUsed = obj["tokensUsed"]?.intValue
        if let d = obj["cost"]?.doubleValue {
            self.cost = d
        } else if let i = obj["cost"]?.intValue {
            self.cost = Double(i)
        } else {
            self.cost = nil
        }
    }
}

/// Cross-episode pattern — what `episodes.patterns` returns per pattern.
struct EpisodePattern: Identifiable, Equatable, Hashable {
    let pattern: String
    let episodeIds: [String]
    let occurrences: Int
    let confidence: Double

    var id: String { pattern }

    init?(rpcValue: RPCValue) {
        guard let obj = rpcValue.objectValue,
              let pattern = obj["pattern"]?.stringValue
        else { return nil }
        self.pattern = pattern
        self.episodeIds = obj["episodeIds"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        self.occurrences = obj["occurrences"]?.intValue ?? 0
        if let d = obj["confidence"]?.doubleValue {
            self.confidence = d
        } else if let i = obj["confidence"]?.intValue {
            self.confidence = Double(i)
        } else {
            self.confidence = 0
        }
    }
}

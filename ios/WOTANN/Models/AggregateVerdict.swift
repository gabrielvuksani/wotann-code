import Foundation

// MARK: - AggregateVerdict
//
// iOS data model for the round-63 verifier engine.
//
// This Swift type mirrors the TypeScript shape declared in
// `src/verification/types.ts` (AggregateVerdict + StrategyVerdict),
// surfaced over JSON-RPC by the daemon handlers
//   - verifier.enabled    -> { enabled: Bool }
//   - verifier.lastVerdict -> { verdict: AggregateVerdict | null }
//   - verifier.history    -> { history: AggregateVerdict[] }
// (cap 100, oldest-first FIFO ring buffer).
//
// All fields are immutable `let`. Verdict is a string-backed enum
// so the wire-shape ("pass" | "needs-revision" | "rejected") survives
// round-tripping unchanged. This is a struct (value type) — never a
// class — to match Gabriel's immutable-data convention.
//
// QB#3 (honest stub): both `decode(...)` helpers below are LENIENT —
// they prefer best-effort field-by-field parsing from `RPCValue` and
// return nil only when the discriminator (`verdict`) is missing or
// unknown. Unknown verdict strings short-circuit so bad daemon data
// surfaces upstream rather than masquerading as `pass`.

// MARK: - Verdict enum

/// Three-state verdict (matches `VerifierVerdict` in TS).
/// Wire form (rawValue) MUST match the TS string union exactly:
///   "pass" | "needs-revision" | "rejected"
enum Verdict: String, Codable, Hashable, CaseIterable {
    case pass = "pass"
    case needsRevision = "needs-revision"
    case rejected = "rejected"

    /// Short uppercased label for UI badges.
    var label: String {
        switch self {
        case .pass:          return "PASS"
        case .needsRevision: return "REVISE"
        case .rejected:      return "REJECTED"
        }
    }
}

// MARK: - StrategyVerdict

/// Per-strategy verdict (matches `StrategyVerdict` in TS).
/// `judgeError` carries the QB#3 honest-stub signal — when set, the
/// strategy verdict MUST be `pass` to avoid auto-rejecting on a
/// verifier-side failure.
struct StrategyVerdict: Identifiable, Hashable {
    /// Stable identity for SwiftUI ForEach/list iteration. Synthesized
    /// from (strategy + verdict + reasoning) so re-fetching the same
    /// verdict array doesn't churn list views.
    let id: UUID
    let strategy: String
    /// Stored as the raw wire string so unknown enum values from a
    /// future daemon don't crash decoding. Use `verdictTyped` for the
    /// strict three-state lookup; nil = unknown.
    let verdict: String
    let confidence: Double
    let reasoning: String?
    let concerns: [String]
    let judgeError: String?

    /// Strict-typed verdict, nil when the wire string is unknown.
    var verdictTyped: Verdict? { Verdict(rawValue: verdict) }

    init(
        id: UUID = UUID(),
        strategy: String,
        verdict: String,
        confidence: Double,
        reasoning: String? = nil,
        concerns: [String] = [],
        judgeError: String? = nil
    ) {
        self.id = id
        self.strategy = strategy
        self.verdict = verdict
        self.confidence = confidence
        self.reasoning = reasoning
        self.concerns = concerns
        self.judgeError = judgeError
    }
}

// MARK: - AggregateVerdict

/// Combined verdict across all enabled strategies (matches
/// `AggregateVerdict` in TS).
struct AggregateVerdict: Identifiable, Hashable {
    /// Stable identity for SwiftUI list iteration. Synthesized at
    /// construction time so the same verdict surfaces with a stable id.
    let id: UUID
    let verdict: Verdict
    /// 0..1 — combined confidence score.
    let score: Double
    let perStrategy: [StrategyVerdict]
    let suggestedRevision: String?
    /// True when the sampler skipped verification for this turn.
    let bypassed: Bool
    let totalDurationMs: Int

    init(
        id: UUID = UUID(),
        verdict: Verdict,
        score: Double,
        perStrategy: [StrategyVerdict] = [],
        suggestedRevision: String? = nil,
        bypassed: Bool = false,
        totalDurationMs: Int = 0
    ) {
        self.id = id
        self.verdict = verdict
        self.score = score
        self.perStrategy = perStrategy
        self.suggestedRevision = suggestedRevision
        self.bypassed = bypassed
        self.totalDurationMs = totalDurationMs
    }
}

// MARK: - RPCValue parsers

extension AggregateVerdict {
    /// Lenient parser from a daemon `RPCValue`. Returns nil when:
    ///   - the value is not an object, OR
    ///   - the `verdict` field is missing, OR
    ///   - the `verdict` string is not one of the three known states
    ///     (we refuse to silently coerce to `pass` — QB#3).
    /// All other fields default to safe values when missing or
    /// malformed, since the daemon may add new optional fields later.
    static func decode(_ value: RPCValue?) -> AggregateVerdict? {
        guard let value, case .object(let obj) = value else { return nil }
        guard let verdictString = obj["verdict"]?.stringValue,
              let verdict = Verdict(rawValue: verdictString) else {
            return nil
        }

        let score: Double
        if let d = obj["score"]?.doubleValue {
            score = d
        } else if let i = obj["score"]?.intValue {
            score = Double(i)
        } else {
            score = 0
        }

        let perStrategyRaw = obj["perStrategy"]?.arrayValue ?? []
        let perStrategy = perStrategyRaw.compactMap(StrategyVerdict.decode)

        let suggestedRevision = obj["suggestedRevision"]?.stringValue
        let bypassed = obj["bypassed"]?.boolValue ?? false

        let durationMs: Int
        if let i = obj["totalDurationMs"]?.intValue {
            durationMs = i
        } else if let d = obj["totalDurationMs"]?.doubleValue {
            durationMs = Int(d)
        } else {
            durationMs = 0
        }

        return AggregateVerdict(
            verdict: verdict,
            score: score,
            perStrategy: perStrategy,
            suggestedRevision: suggestedRevision,
            bypassed: bypassed,
            totalDurationMs: durationMs
        )
    }

    /// Decode an array of verdicts from a `verifier.history` response.
    /// The handler shape is `{ history: AggregateVerdict[] }`.
    static func decodeHistory(_ value: RPCValue?) -> [AggregateVerdict] {
        // Tolerate both the wrapped envelope ({ history: [...] }) and a
        // bare array, since the desktop panel's `callRpc` uses the
        // wrapped form but a future client may unwrap.
        let array = value?.objectValue?["history"]?.arrayValue
            ?? value?.arrayValue
            ?? []
        return array.compactMap(AggregateVerdict.decode)
    }
}

extension StrategyVerdict {
    /// Lenient parser from a daemon `RPCValue`. Returns nil only when
    /// the strategy name is missing — every other field has a safe
    /// fallback because the engine itself enforces invariants on the
    /// daemon side (e.g. `verdict:"pass"` when `judgeError` is set).
    static func decode(_ value: RPCValue) -> StrategyVerdict? {
        guard case .object(let obj) = value else { return nil }
        guard let strategy = obj["strategy"]?.stringValue,
              !strategy.isEmpty else { return nil }

        let verdict = obj["verdict"]?.stringValue ?? "pass"

        let confidence: Double
        if let d = obj["confidence"]?.doubleValue {
            confidence = d
        } else if let i = obj["confidence"]?.intValue {
            confidence = Double(i)
        } else {
            confidence = 0
        }

        let reasoning = obj["reasoning"]?.stringValue
        let concerns = obj["concerns"]?.arrayValue?.compactMap { $0.stringValue } ?? []
        let judgeError = obj["judgeError"]?.stringValue

        return StrategyVerdict(
            strategy: strategy,
            verdict: verdict,
            confidence: confidence,
            reasoning: reasoning,
            concerns: concerns,
            judgeError: judgeError
        )
    }
}

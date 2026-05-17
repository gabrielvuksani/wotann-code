import Foundation

/// ModelAmplifierService — iOS Swift binding for the small-model
/// amplifier RPC handlers (`model.size.classify` +
/// `amplifier.config.recommend`).
///
/// Why this exists
/// ───────────────
/// The TypeScript handlers shipped in commit 7755b66 expose the size
/// tier classifier + amplifier-config selector over the kairos-rpc
/// namespace iOS / desktop / TUI all use. This Swift binding wraps
/// those endpoints in a typed iOS API so the Settings view can show
/// "running on a 7B model" badges and SwiftUI consumers can react to
/// tier changes without hand-rolling RPC envelopes.
///
/// Cross-surface guarantee: a 4B Gemma classified as `tiny` on the
/// daemon side returns the same tier here — single source of truth in
/// src/providers/model-size-classifier.ts.
///
/// Quality bars
///   - QB#1 immutability: returned `ModelSizeClassification` and
///     `AmplifierConfig` structs are value types (Swift structs); no
///     hidden mutable state on the service itself beyond the cache.
///   - QB#6 honest fallback: RPC errors surface as throwing failures
///     the caller pattern-matches against; this service never
///     fabricates a tier when the daemon is unreachable.
///   - QB#7 per-call state: the optional 60s cache is process-local
///     and explicitly purgeable via `clearCache()`.
@MainActor
final class ModelAmplifierService: ObservableObject {
    /// Coarse size tier mirrored from src/providers/model-size-classifier.ts.
    enum ModelSizeTier: String, Codable, Hashable, Sendable {
        case tiny, small, medium, large, unknown
    }

    /// Classification result for a model id. Mirrors the TypeScript
    /// `ModelSizeClassification` interface verbatim.
    struct ModelSizeClassification: Codable, Hashable, Sendable {
        let modelId: String
        let tier: ModelSizeTier
        let paramsB: Double?
        let reason: String
    }

    /// Amplifier profile — drives downstream middleware behaviour
    /// (verifier sampling rate, reasoning multiplier, etc.). Mirrors
    /// `SmallModelAmplifierProfile` from the TS side.
    struct AmplifierProfile: Codable, Hashable, Sendable {
        let tier: ModelSizeTier
        let reasoningBudgetMultiplier: Double
        let verifierSamplingRate: Double
        let toolRetryBudget: Int
        let contextFoldRatio: Double
        let eagerInputSanitize: Bool
        let toolOutputCharLimit: Int
    }

    /// Recommended `AmplifierConfig` for a given model id. Pairs with
    /// the TypeScript `getAmplifierConfigForModel` selector. Mirrors
    /// the `AmplifierConfig` interface in src/intelligence/amplifier.ts
    /// — keep field-for-field synchrony when extending.
    struct AmplifierConfig: Codable, Hashable, Sendable {
        let mandatoryPlanning: Bool
        let progressiveReasoning: Bool
        let forcedVerification: Bool
        let semanticDiscovery: Bool
        let toolCallCorrection: Bool
        let preCompletionChecklist: Bool
        let reasoningBudgetMultiplier: Double
        let mandatoryRetrieval: Bool
        /// Plan-and-Solve preamble (arXiv:2305.04091). Default-ON for
        /// tiny/small tiers in the daemon-side selector; medium/large
        /// receive false.
        let planAndSolve: Bool
        /// Few-shot exemplar injection (Brown et al. 2020 / Touvron 2023).
        /// Default-ON for tiny/small; off for medium/large/unknown.
        let injectExemplars: Bool
    }

    /// Combined response from `model.size.classify` — both the
    /// classification and the amplifier profile travel together so the
    /// view only needs one RPC per model.
    struct ClassificationResponse: Codable, Hashable, Sendable {
        let ok: Bool
        let classification: ModelSizeClassification?
        let amplifierProfile: AmplifierProfile?
        let error: String?
    }

    /// Response from `amplifier.config.recommend`.
    struct ConfigResponse: Codable, Hashable, Sendable {
        let ok: Bool
        let modelId: String?
        let config: AmplifierConfig?
        let error: String?
    }

    /// 60-second TTL cache: per-session model lookups don't change
    /// (classifier is pure), so caching avoids hitting the daemon on
    /// every status-bar render.
    private struct CacheEntry<V> {
        let value: V
        let expiresAt: Date
    }
    private var classificationCache: [String: CacheEntry<ClassificationResponse>] = [:]
    private var configCache: [String: CacheEntry<ConfigResponse>] = [:]
    private let cacheTtl: TimeInterval = 60

    private let rpc: RPCClient

    init(rpc: RPCClient) {
        self.rpc = rpc
    }

    /// Resolve the tier + amplifier profile for `modelId`. Caches the
    /// result for 60 seconds; pass `useCache: false` to force a fresh
    /// RPC call.
    func classify(modelId: String, useCache: Bool = true) async throws -> ClassificationResponse {
        if useCache, let cached = classificationCache[modelId], cached.expiresAt > Date() {
            return cached.value
        }
        let response = try await rpc.send(
            "model.size.classify",
            params: ["modelId": .string(modelId)]
        )
        let decoded = try decodeClassification(response)
        classificationCache[modelId] = CacheEntry(
            value: decoded,
            expiresAt: Date().addingTimeInterval(cacheTtl)
        )
        return decoded
    }

    /// Fetch the recommended `AmplifierConfig` for `modelId`. Pairs
    /// with the TS `getAmplifierConfigForModel` selector. Cached.
    func recommendConfig(modelId: String, useCache: Bool = true) async throws -> ConfigResponse {
        if useCache, let cached = configCache[modelId], cached.expiresAt > Date() {
            return cached.value
        }
        let response = try await rpc.send(
            "amplifier.config.recommend",
            params: ["modelId": .string(modelId)]
        )
        let decoded = try decodeConfig(response)
        configCache[modelId] = CacheEntry(
            value: decoded,
            expiresAt: Date().addingTimeInterval(cacheTtl)
        )
        return decoded
    }

    /// Purge both caches. Call after the user changes which model they
    /// have available locally (e.g. ollama pull a different model).
    func clearCache() {
        classificationCache.removeAll()
        configCache.removeAll()
    }

    // MARK: - Convenience helpers used by SwiftUI views

    /// One-letter glyph for the badge: t/s/m/L/?. Mirrors the
    /// ModelTierBadge.tsx (031b046) TUI primitive so the iOS surface
    /// looks like the TUI surface.
    static func tierGlyph(_ tier: ModelSizeTier) -> String {
        switch tier {
        case .tiny: return "t"
        case .small: return "s"
        case .medium: return "m"
        case .large: return "L"
        case .unknown: return "?"
        }
    }

    /// Human-readable label for help / accessibility / tooltips.
    static func tierLabel(_ tier: ModelSizeTier) -> String {
        switch tier {
        case .tiny: return "tiny (<3B)"
        case .small: return "small (3-8B)"
        case .medium: return "medium (9-30B)"
        case .large: return "large (>30B)"
        case .unknown: return "unknown size"
        }
    }

    // MARK: - Private decode helpers — typed-value pattern matching the
    //          rest of WOTANN's iOS services (see ApprovalQueueService).

    private func decodeClassification(_ response: RPCResponse) throws -> ClassificationResponse {
        let obj = response.result?.objectValue ?? [:]
        let ok = obj["ok"]?.boolValue ?? false
        let error = obj["error"]?.stringValue
        let classification = decodeClassificationCore(obj["classification"]?.objectValue)
        let profile = decodeProfile(obj["amplifierProfile"]?.objectValue)
        return ClassificationResponse(
            ok: ok,
            classification: classification,
            amplifierProfile: profile,
            error: error
        )
    }

    private func decodeClassificationCore(
        _ obj: [String: RPCValue]?
    ) -> ModelSizeClassification? {
        guard let obj = obj,
              let modelId = obj["modelId"]?.stringValue,
              let tierRaw = obj["tier"]?.stringValue,
              let tier = ModelSizeTier(rawValue: tierRaw),
              let reason = obj["reason"]?.stringValue
        else { return nil }
        let paramsB = obj["paramsB"]?.doubleValue
        return ModelSizeClassification(
            modelId: modelId,
            tier: tier,
            paramsB: paramsB,
            reason: reason
        )
    }

    private func decodeProfile(_ obj: [String: RPCValue]?) -> AmplifierProfile? {
        guard let obj = obj,
              let tierRaw = obj["tier"]?.stringValue,
              let tier = ModelSizeTier(rawValue: tierRaw),
              let multiplier = obj["reasoningBudgetMultiplier"]?.doubleValue,
              let sampling = obj["verifierSamplingRate"]?.doubleValue,
              let retry = obj["toolRetryBudget"]?.doubleValue,
              let foldRatio = obj["contextFoldRatio"]?.doubleValue,
              let eager = obj["eagerInputSanitize"]?.boolValue,
              let limit = obj["toolOutputCharLimit"]?.doubleValue
        else { return nil }
        return AmplifierProfile(
            tier: tier,
            reasoningBudgetMultiplier: multiplier,
            verifierSamplingRate: sampling,
            toolRetryBudget: Int(retry),
            contextFoldRatio: foldRatio,
            eagerInputSanitize: eager,
            toolOutputCharLimit: Int(limit)
        )
    }

    private func decodeConfig(_ response: RPCResponse) throws -> ConfigResponse {
        let obj = response.result?.objectValue ?? [:]
        let ok = obj["ok"]?.boolValue ?? false
        let modelId = obj["modelId"]?.stringValue
        let error = obj["error"]?.stringValue
        let cfgObj = obj["config"]?.objectValue
        var config: AmplifierConfig? = nil
        if let cfgObj = cfgObj,
           let multiplier = cfgObj["reasoningBudgetMultiplier"]?.doubleValue {
            config = AmplifierConfig(
                mandatoryPlanning: cfgObj["mandatoryPlanning"]?.boolValue ?? false,
                progressiveReasoning: cfgObj["progressiveReasoning"]?.boolValue ?? false,
                forcedVerification: cfgObj["forcedVerification"]?.boolValue ?? false,
                semanticDiscovery: cfgObj["semanticDiscovery"]?.boolValue ?? false,
                toolCallCorrection: cfgObj["toolCallCorrection"]?.boolValue ?? false,
                preCompletionChecklist: cfgObj["preCompletionChecklist"]?.boolValue ?? false,
                reasoningBudgetMultiplier: multiplier,
                mandatoryRetrieval: cfgObj["mandatoryRetrieval"]?.boolValue ?? false,
                planAndSolve: cfgObj["planAndSolve"]?.boolValue ?? false,
                injectExemplars: cfgObj["injectExemplars"]?.boolValue ?? false
            )
        }
        return ConfigResponse(ok: ok, modelId: modelId, config: config, error: error)
    }
}

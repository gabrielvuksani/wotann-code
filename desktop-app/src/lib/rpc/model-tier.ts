/**
 * model-tier — typed RPC client for the daemon's
 * `model.size.classify` + `amplifier.config.recommend` methods.
 *
 * Why this exists
 * ───────────────
 * The Desktop chrome needs to mirror the TUI's `ModelTierBadge`
 * (src/ui/components/v3/ModelTierBadge.tsx) — a small inline chip
 * that classifies the active model as tiny/small/medium/large and
 * shows which amplifier scaffolding is active for that tier.
 *
 * Both RPCs already exist in the daemon (see
 * src/daemon/kairos-rpc.ts:4265 and :4286). This module is a
 * narrow, fully-typed pass-through that:
 *   1. validates the daemon's reply shape on each call,
 *   2. surfaces errors via `MoldelTierRpcError`-style tagged results
 *      rather than a silent fallback to "medium" (QB#6),
 *   3. keeps the rpcCall ↔ React boundary clean so consumers do not
 *      have to know the daemon's wire format.
 *
 * Quality bars
 *   - QB#1 immutability: returned objects are spreads of the daemon
 *     reply; no mutation in flight.
 *   - QB#6 honest fallback: never returns "medium" on error. Returns
 *     a tagged `{ ok: false, error: "..." }` so the caller can render
 *     a structured error state.
 */
import { commands } from "../../hooks/useTauriCommand";

// ── Public types ────────────────────────────────────────────────────────────

/**
 * Mirrors `ModelSizeTier` from src/providers/model-size-classifier.ts.
 * Kept duplicated (not imported from `src/`) because the Desktop build
 * is a separate package — pulling cross-package types couples the
 * Tauri webview bundle to TS source files outside its tsconfig
 * include list.
 */
export type ModelSizeTier = "tiny" | "small" | "medium" | "large" | "unknown";

export interface ModelSizeClassification {
  readonly modelId: string;
  readonly tier: ModelSizeTier;
  readonly paramsB: number | null;
  readonly reason: string;
}

/**
 * Profile bundle returned alongside the classification. Used by the
 * badge tooltip to show which scaffolding layers are active for the
 * active model size. Mirrors `SmallModelAmplifierProfile` from
 * src/providers/model-size-classifier.ts.
 */
export interface AmplifierProfile {
  readonly tier: ModelSizeTier;
  readonly reasoningBudgetMultiplier: number;
  readonly verifierSamplingRate: number;
  readonly toolRetryBudget: number;
  readonly contextFoldRatio: number;
  readonly eagerInputSanitize: boolean;
  readonly toolOutputCharLimit: number;
}

/**
 * Subset of `AmplifierConfig` from src/intelligence/amplifier.ts that
 * the badge's tooltip surfaces (12 toggleable layers + the reasoning
 * multiplier). The daemon returns the full bundle; we capture the
 * known shape here and pass through unknown keys via index signature.
 */
export interface AmplifierConfig {
  readonly mandatoryPlanning?: boolean;
  readonly progressiveReasoning?: boolean;
  readonly forcedVerification?: boolean;
  readonly semanticDiscovery?: boolean;
  readonly toolCallCorrection?: boolean;
  readonly preCompletionChecklist?: boolean;
  readonly reasoningBudgetMultiplier?: number;
  readonly mandatoryRetrieval?: boolean;
  readonly planAndSolve?: boolean;
  readonly injectExemplars?: boolean;
  readonly eagerInputSanitize?: boolean;
  readonly toolOutputCharLimit?: number;
}

export interface ClassifyResult {
  readonly classification: ModelSizeClassification;
  readonly amplifierProfile: AmplifierProfile;
}

export type RpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// ── Validators ──────────────────────────────────────────────────────────────

const VALID_TIERS: ReadonlySet<ModelSizeTier> = new Set([
  "tiny",
  "small",
  "medium",
  "large",
  "unknown",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asTier(value: unknown): ModelSizeTier | null {
  if (typeof value !== "string") return null;
  return VALID_TIERS.has(value as ModelSizeTier) ? (value as ModelSizeTier) : null;
}

function parseClassification(value: unknown): ModelSizeClassification | null {
  if (!isRecord(value)) return null;
  const tier = asTier(value["tier"]);
  if (tier === null) return null;
  const modelId = typeof value["modelId"] === "string" ? value["modelId"] : "";
  const paramsB =
    typeof value["paramsB"] === "number"
      ? value["paramsB"]
      : value["paramsB"] === null
        ? null
        : null;
  const reason =
    typeof value["reason"] === "string" ? value["reason"] : "";
  return { modelId, tier, paramsB, reason };
}

function parseAmplifierProfile(value: unknown): AmplifierProfile | null {
  if (!isRecord(value)) return null;
  const tier = asTier(value["tier"]);
  if (tier === null) return null;
  return {
    tier,
    reasoningBudgetMultiplier:
      typeof value["reasoningBudgetMultiplier"] === "number"
        ? value["reasoningBudgetMultiplier"]
        : 1.0,
    verifierSamplingRate:
      typeof value["verifierSamplingRate"] === "number"
        ? value["verifierSamplingRate"]
        : 0,
    toolRetryBudget:
      typeof value["toolRetryBudget"] === "number"
        ? value["toolRetryBudget"]
        : 0,
    contextFoldRatio:
      typeof value["contextFoldRatio"] === "number"
        ? value["contextFoldRatio"]
        : 1.0,
    eagerInputSanitize: value["eagerInputSanitize"] === true,
    toolOutputCharLimit:
      typeof value["toolOutputCharLimit"] === "number"
        ? value["toolOutputCharLimit"]
        : 0,
  };
}

function parseAmplifierConfig(value: unknown): AmplifierConfig | null {
  if (!isRecord(value)) return null;
  // Pass through known keys with the right types; ignore everything else.
  const cfg: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (typeof v === "boolean" || typeof v === "number") {
      cfg[key] = v;
    }
  }
  return cfg as AmplifierConfig;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Call `model.size.classify` on the daemon. Returns a tagged
 * outcome — `{ ok: true, value }` on success, `{ ok: false, error }`
 * when the daemon errors or the reply shape is malformed.
 *
 * NEVER silently falls back to a default tier — QB#6.
 */
export async function classifyModelSize(
  modelId: string,
): Promise<RpcOutcome<ClassifyResult>> {
  if (typeof modelId !== "string" || modelId.length === 0) {
    return { ok: false, error: "modelId required" };
  }
  const raw = await commands.rpcCall("model.size.classify", { modelId });
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    const err =
      typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call";
    return { ok: false, error: err };
  }
  const classification = parseClassification(raw["classification"]);
  const amplifierProfile = parseAmplifierProfile(raw["amplifierProfile"]);
  if (classification === null || amplifierProfile === null) {
    return {
      ok: false,
      error: "malformed reply: missing classification or amplifierProfile",
    };
  }
  return { ok: true, value: { classification, amplifierProfile } };
}

/**
 * Call `amplifier.config.recommend` on the daemon. Returns the tier-
 * appropriate config bundle the harness applies for `modelId`.
 *
 * Same tagged-outcome pattern as `classifyModelSize`.
 */
export async function recommendAmplifierConfig(
  modelId: string,
): Promise<RpcOutcome<AmplifierConfig>> {
  if (typeof modelId !== "string" || modelId.length === 0) {
    return { ok: false, error: "modelId required" };
  }
  const raw = await commands.rpcCall("amplifier.config.recommend", {
    modelId,
  });
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    const err =
      typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call";
    return { ok: false, error: err };
  }
  const config = parseAmplifierConfig(raw["config"]);
  if (config === null) {
    return { ok: false, error: "malformed reply: missing config" };
  }
  return { ok: true, value: config };
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  parseClassification,
  parseAmplifierProfile,
  parseAmplifierConfig,
});

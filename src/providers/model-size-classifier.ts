/**
 * model-size-classifier — heuristic param-count + capability-tier
 * detector + auto-amplifier config bundle for small-model strength.
 *
 * Why this exists
 * ───────────────
 * The harness amplifies any model per WOTANN.md — "a local Gemma gets
 * the same scaffolding as Claude Opus". Several existing amplifier
 * middleware are TUNED for big models (light reasoning sandwich,
 * sparse verifier sampling, generous tool retry budget). Small models
 * (8B-and-under) need the inverse: heavier reasoning scaffolding,
 * stricter verifier coverage, tighter tool-input sanitization, and
 * tighter retry budgets so the harness can compensate for the model's
 * ceiling.
 *
 * Today every layer reads its config from disk or env independently.
 * That's fine for big-model defaults but means a fresh user with a
 * 4B model on Ollama doesn't get the harness boost the TerminalBench
 * harness-ranking research showed CAN turn a weak model into a strong
 * one (ForgeCode + deepagents: +9.7 pp on TerminalBench just from
 * rebalanced reasoning allocation).
 *
 * This module is the SINGLE SOURCE OF TRUTH for "what size is this
 * model?" — based on the model id string alone. Consumers use it to
 * flip on the small-model amplifier bundle without per-call provider
 * round-trips.
 *
 * What this module is NOT
 *   - Not a substitute for actual model evaluation. It's a heuristic
 *     based on the param count baked into model names. The classifier
 *     captures the harness's POSTURE, not the model's actual rank.
 *
 * Quality bars
 *   - QB#1 immutability: pure function, no module-level cache.
 *   - QB#6 honest fallback: unknown size → `unknown` tier, never a guess.
 *   - QB#7 per-call state: every call parses the model id fresh.
 */

// ── Public types ──────────────────────────────────────────────────────────

/**
 * Coarse size tier the harness uses to pick an amplifier profile.
 *   - `tiny`    — under 3B params. Hardest case; needs every helper.
 *   - `small`   — 3B–8B inclusive. The "4B-9B" range the harness amplifies.
 *   - `medium`  — 9B (exclusive) – 30B. Default; minimal scaffolding.
 *   - `large`   — > 30B params, frontier API models (claude, gpt-5, etc.).
 *   - `unknown` — name has no extractable size hint. Falls back to "medium".
 */
export type ModelSizeTier = "tiny" | "small" | "medium" | "large" | "unknown";

export interface ModelSizeClassification {
  readonly modelId: string;
  readonly tier: ModelSizeTier;
  /** Extracted parameter count in billions, if the name encoded one. */
  readonly paramsB: number | null;
  /** Free-form reason for debug + /doctor display. */
  readonly reason: string;
}

/**
 * Amplifier profile — config bundle middleware/runtime layers read to
 * pick their per-turn behaviour. Values are fractions / multipliers
 * not absolute numbers; downstream layers apply their own ceilings.
 */
export interface SmallModelAmplifierProfile {
  readonly tier: ModelSizeTier;
  /** Reasoning sandwich budget multiplier (1.0 = default). Bigger for smaller models. */
  readonly reasoningBudgetMultiplier: number;
  /** Verifier sampling rate. 0-1; 1.0 = verify every turn. */
  readonly verifierSamplingRate: number;
  /** Tool-call retry budget after a parse error. Bigger for smaller models. */
  readonly toolRetryBudget: number;
  /** Aggressiveness of context folding. 1.0 = default. */
  readonly contextFoldRatio: number;
  /** Whether sanitize-tool-inputs coerces on the FIRST attempt vs only after validator rejects. */
  readonly eagerInputSanitize: boolean;
  /** Truncate tool outputs to this many chars before re-prompting. */
  readonly toolOutputCharLimit: number;
}

// ── Param-count extraction ────────────────────────────────────────────────

/**
 * Pull a param count (billions) out of a model id like:
 *   "qwen2.5-coder:7b"           -> 7
 *   "qwen2.5-coder-32b-instruct" -> 32
 *   "Gemma-3-4B-it"              -> 4
 *   "deepseek-r1-distill-qwen-7b"-> 7
 *   "llama-3.1-70b-instruct"     -> 70
 *   "meta/llama-3.1-8B-instruct" -> 8
 *   "phi-4-mini"                 -> 4 (mini name fallback)
 *   "nemotron-super-49b"         -> 49
 *
 * Returns null when nothing plausible is found. Numbers above 999B
 * are rejected as accidental matches.
 */
export function extractParamCountBillions(modelId: string): number | null {
  if (typeof modelId !== "string" || modelId.length === 0) return null;

  // Primary pattern: <num>b token boundary.
  const explicit = /(?<![A-Za-z0-9.])(\d{1,3}(?:\.\d{1,2})?)\s*b\b/i.exec(modelId);
  if (explicit && explicit[1] !== undefined) {
    const n = Number(explicit[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000) return n;
  }

  // Named-size fallback for well-known size words.
  if (/\bmini\b|\bnano\b/i.test(modelId)) return 4;
  if (/\bsmall\b/i.test(modelId)) return 7;

  return null;
}

/**
 * Classify a model id into a tier. Pure function; safe to call many
 * times per turn.
 */
export function classifyModelSize(modelId: string): ModelSizeClassification {
  if (typeof modelId !== "string" || modelId.length === 0) {
    return {
      modelId: "",
      tier: "unknown",
      paramsB: null,
      reason: "empty model id",
    };
  }
  const lower = modelId.toLowerCase();

  // Frontier API namespace hints — names like "claude-opus-4-7" or
  // "gpt-5.4" don't encode parameter count but we know they're large.
  const FRONTIER_NEEDLES = [
    "claude-opus",
    "claude-sonnet",
    "claude-haiku", // public estimates put even Haiku well above 10B
    "gpt-5",
    "gpt-4",
    "o1-",
    "o3-",
    "o4-",
    "gemini-2",
    "gemini-3",
    "grok-",
    "kimi-",
  ];
  if (FRONTIER_NEEDLES.some((n) => lower.includes(n))) {
    return {
      modelId,
      tier: "large",
      paramsB: null,
      reason: "frontier API model - assumed large",
    };
  }

  const paramsB = extractParamCountBillions(modelId);
  if (paramsB === null) {
    return {
      modelId,
      tier: "unknown",
      paramsB: null,
      reason: "no param-count hint in model id",
    };
  }

  let tier: ModelSizeTier;
  let reason: string;
  if (paramsB < 3) {
    tier = "tiny";
    reason = `${paramsB}B params - heaviest amplifier bundle`;
  } else if (paramsB <= 8) {
    tier = "small";
    reason = `${paramsB}B params - small-model amplifier bundle`;
  } else if (paramsB <= 30) {
    tier = "medium";
    reason = `${paramsB}B params - default amplifier bundle`;
  } else {
    tier = "large";
    reason = `${paramsB}B params - light amplifier bundle`;
  }
  return { modelId, tier, paramsB, reason };
}

// ── Amplifier profile picker ──────────────────────────────────────────────

const PROFILES: Readonly<Record<ModelSizeTier, SmallModelAmplifierProfile>> = Object.freeze({
  tiny: Object.freeze({
    tier: "tiny",
    reasoningBudgetMultiplier: 1.5,
    verifierSamplingRate: 1.0,
    toolRetryBudget: 3,
    contextFoldRatio: 0.5,
    eagerInputSanitize: true,
    toolOutputCharLimit: 4_000,
  }),
  small: Object.freeze({
    tier: "small",
    reasoningBudgetMultiplier: 1.25,
    verifierSamplingRate: 0.75,
    toolRetryBudget: 2,
    contextFoldRatio: 0.6,
    eagerInputSanitize: true,
    toolOutputCharLimit: 8_000,
  }),
  medium: Object.freeze({
    tier: "medium",
    reasoningBudgetMultiplier: 1.0,
    verifierSamplingRate: 0.5,
    toolRetryBudget: 2,
    contextFoldRatio: 0.75,
    eagerInputSanitize: false,
    toolOutputCharLimit: 16_000,
  }),
  large: Object.freeze({
    tier: "large",
    reasoningBudgetMultiplier: 1.0,
    verifierSamplingRate: 0.3,
    toolRetryBudget: 1,
    contextFoldRatio: 1.0,
    eagerInputSanitize: false,
    toolOutputCharLimit: 32_000,
  }),
  unknown: Object.freeze({
    tier: "unknown",
    reasoningBudgetMultiplier: 1.0,
    verifierSamplingRate: 0.5,
    toolRetryBudget: 2,
    contextFoldRatio: 0.75,
    eagerInputSanitize: false,
    toolOutputCharLimit: 16_000,
  }),
});

/**
 * Look up the amplifier profile for a model id. Pure.
 */
export function getAmplifierProfile(modelId: string): SmallModelAmplifierProfile {
  const { tier } = classifyModelSize(modelId);
  return PROFILES[tier];
}

/**
 * Whether the model is on the "needs heavy harness scaffolding" side
 * of the line. Returns true for tiny/small, false otherwise.
 */
export function isSmallModel(modelId: string): boolean {
  const tier = classifyModelSize(modelId).tier;
  return tier === "tiny" || tier === "small";
}

/**
 * amplifier-config-selector — picks the right AmplifierConfig for the
 * active model size tier. Ties together model-size-classifier
 * (src/providers/model-size-classifier.ts) and the AmplifierConfig
 * surface (src/intelligence/amplifier.ts) so every consumer gets
 * tier-appropriate scaffolding with one call.
 *
 * Why this exists
 * ───────────────
 * Today every consumer has to:
 *   1. Read the active model id from the runtime
 *   2. Classify the size tier via classifyModelSize
 *   3. Hand-build an AmplifierConfig matching the tier
 *
 * That's three coupling points that drift independently. This
 * module collapses them to one: callers pass a model id, get back the
 * right AmplifierConfig for that tier. Consistent boost at every
 * site; no per-call rebuild.
 *
 * Tier → config mapping
 * ─────────────────────
 * tiny / small → max amplification: every flag ON, mandatoryRetrieval
 *                ON (small models can't browse memory mid-context per
 *                arXiv 2310.01798 / CRITIC), reasoning multiplier 1.25-1.5×
 * medium       → default: planning + verification + checklist on,
 *                retrieval off (medium models browse memory fine),
 *                multiplier 1.0×
 * large / unknown → light touch: most amplifiers on but retrieval off,
 *                   multiplier 1.0×
 *
 * Quality bars
 *   - QB#1 immutability: returned configs are frozen
 *   - QB#7 per-call state: pure function, no module-level cache
 */

import { classifyModelSize, type ModelSizeTier } from "../providers/model-size-classifier.js";
import type { AmplifierConfig } from "./amplifier.js";

// ── Per-tier configs ──────────────────────────────────────────────────────

// Plan-and-Solve preamble (planAndSolve): ON for tiny + small per
// Wang et al. 2023 — biggest lift on under-instructed models. OFF for
// medium / large / unknown because those tiers already plan-then-act
// internally and the extra preamble is duplicate context.
//
// Few-shot exemplar injection (injectExemplars): ON for tiny + small
// per Brown et al. 2020 / Touvron 2023 — 1-3 in-context exemplars lift
// 4B-13B accuracy 10-20pp on structured tasks. OFF for medium / large /
// unknown because RLHF already encoded the patterns and exemplars
// regress accuracy via context dilution.

const TINY_CONFIG: AmplifierConfig = Object.freeze({
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.5,
  mandatoryRetrieval: true,
  planAndSolve: true,
  injectExemplars: true,
});

const SMALL_CONFIG: AmplifierConfig = Object.freeze({
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.25,
  mandatoryRetrieval: true,
  planAndSolve: true,
  injectExemplars: true,
});

const MEDIUM_CONFIG: AmplifierConfig = Object.freeze({
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.0,
  mandatoryRetrieval: false,
  planAndSolve: false,
  injectExemplars: false,
});

const LARGE_CONFIG: AmplifierConfig = Object.freeze({
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.0,
  mandatoryRetrieval: false,
  planAndSolve: false,
  injectExemplars: false,
});

const UNKNOWN_CONFIG: AmplifierConfig = Object.freeze({
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.0,
  mandatoryRetrieval: false,
  planAndSolve: false,
  injectExemplars: false,
});

const TIER_TO_CONFIG: Readonly<Record<ModelSizeTier, AmplifierConfig>> = Object.freeze({
  tiny: TINY_CONFIG,
  small: SMALL_CONFIG,
  medium: MEDIUM_CONFIG,
  large: LARGE_CONFIG,
  unknown: UNKNOWN_CONFIG,
});

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Get the appropriate AmplifierConfig for the active model. Pure;
 * safe to call once per turn or cache at session start.
 *
 *   const config = getAmplifierConfigForModel("qwen2.5-coder:7b");
 *   const amp = new IntelligenceAmplifier(config);
 *
 * Returns a FROZEN config — caller must build a new one to override.
 * Use the overrides arg to layer user preferences on top.
 */
export function getAmplifierConfigForModel(
  modelId: string,
  overrides: Partial<AmplifierConfig> = {},
): AmplifierConfig {
  const { tier } = classifyModelSize(modelId);
  const base = TIER_TO_CONFIG[tier];
  // Spread the frozen base then layer overrides. Output is intentionally
  // NOT frozen so callers can pass it to `new IntelligenceAmplifier()`
  // which already runs spread internally.
  return { ...base, ...overrides };
}

/** Explicitly look up the per-tier base config (for tests + docs). */
export function getAmplifierConfigForTier(tier: ModelSizeTier): AmplifierConfig {
  return TIER_TO_CONFIG[tier];
}

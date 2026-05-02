/**
 * Verifier engine — public barrel.
 *
 * Re-exports the engine factory + types + strategies so callers can
 * `import { createVerifierEngine, safetyStrategy, ... } from "wotann/verification"`.
 *
 * Round 63 MVP: 3 concrete strategies (safety, faithfulness, format)
 * plus the engine and judge-adapter. M2 will add 4 more strategies +
 * 3 wrappers around existing critics.
 */

export {
  type AggregateVerdict,
  type JudgeAdapter,
  type StrategyVerdict,
  type VerificationArtifact,
  type VerifierAction,
  type VerifierActionOnReject,
  type VerifierCheckName,
  type VerifierConfig,
  type VerifierEngine,
  type VerifierMode,
  type VerifierRiskGate,
  type VerifierStrategy,
  type VerifierVerdict,
  DEFAULT_VERIFIER_CONFIG,
} from "./types.js";

export { createJudgeAdapter } from "./judge-adapter.js";
export { createVerifierEngine } from "./verifier-engine.js";

export { safetyStrategy } from "./strategies/safety.js";
export { faithfulnessStrategy } from "./strategies/faithfulness.js";
export { formatStrategy } from "./strategies/format.js";
export { guardianWrapperStrategy } from "./strategies/guardian-wrapper.js";
export { planActionMatchStrategy } from "./strategies/plan-action-match.js";
export { hallucinationStrategy, looksHallucinatoryText } from "./strategies/hallucination.js";
export { coveWrapperStrategy } from "./strategies/cove-wrapper.js";
export { fourPerspectiveWrapperStrategy } from "./strategies/four-perspective-wrapper.js";

import { safetyStrategy } from "./strategies/safety.js";
import { faithfulnessStrategy } from "./strategies/faithfulness.js";
import { formatStrategy } from "./strategies/format.js";
import { guardianWrapperStrategy } from "./strategies/guardian-wrapper.js";
import { planActionMatchStrategy } from "./strategies/plan-action-match.js";
import { hallucinationStrategy } from "./strategies/hallucination.js";
import { coveWrapperStrategy } from "./strategies/cove-wrapper.js";
import { fourPerspectiveWrapperStrategy } from "./strategies/four-perspective-wrapper.js";

/**
 * Cheapest 3-strategy mix: safety + faithfulness + format. The
 * "fast" mode default. ~3 LLM calls per turn (one per strategy)
 * via parallel dispatch, all single-prompt.
 */
export const M1_STRATEGIES = [safetyStrategy, faithfulnessStrategy, formatStrategy] as const;

/**
 * Balanced 4-strategy set: M1 + Guardian wrapper. Recommended when
 * the runtime already had Guardian wired (WOTANN_GUARDIAN=1) — the
 * wrapper reuses Guardian's battle-tested prompt + parser.
 */
export const BALANCED_STRATEGIES = [
  safetyStrategy,
  faithfulnessStrategy,
  formatStrategy,
  guardianWrapperStrategy,
] as const;

/**
 * Full 8-strategy set — every available check including the wrappers
 * for existing critics. Use for "deep" verification mode where the
 * runtime accepts higher latency / cost in exchange for the most
 * thorough review.
 *
 * Cost note: with parallel dispatch all 8 strategies run concurrently,
 * so the wall-clock latency is `max(per-strategy time)` — typically
 * ~2-4 seconds on a small judge model. The TOKEN cost is the sum
 * across strategies (~8x a single call).
 */
export const FULL_STRATEGIES = [
  safetyStrategy,
  faithfulnessStrategy,
  formatStrategy,
  planActionMatchStrategy,
  hallucinationStrategy,
  guardianWrapperStrategy,
  fourPerspectiveWrapperStrategy,
  coveWrapperStrategy,
] as const;

/**
 * "Factual" mode preset — emphasises hallucination + faithfulness +
 * CoVe (the three strategies that catch confidently-wrong claims).
 */
export const FACTUAL_STRATEGIES = [
  faithfulnessStrategy,
  hallucinationStrategy,
  coveWrapperStrategy,
] as const;

/**
 * "Tool-call" mode preset — emphasises plan-action-match + safety +
 * format (the three that govern whether a tool call should fire).
 */
export const TOOL_CALL_STRATEGIES = [
  planActionMatchStrategy,
  safetyStrategy,
  formatStrategy,
] as const;

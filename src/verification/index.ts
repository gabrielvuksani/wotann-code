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

import { safetyStrategy } from "./strategies/safety.js";
import { faithfulnessStrategy } from "./strategies/faithfulness.js";
import { formatStrategy } from "./strategies/format.js";
import { guardianWrapperStrategy } from "./strategies/guardian-wrapper.js";

/**
 * Convenience: the M1 strategy set (safety + faithfulness + format).
 * Pass to createVerifierEngine when you want the cheapest 3-strategy
 * mix without manually importing each.
 *
 * M2 will add: plan-action-match, hallucination, four-perspective-wrapper,
 * cove-wrapper. The guardian-wrapper is already available in M1.5
 * (BALANCED_STRATEGIES below) — it activates the existing battle-tested
 * Guardian module via the new engine.
 */
export const M1_STRATEGIES = [safetyStrategy, faithfulnessStrategy, formatStrategy] as const;

/**
 * Balanced strategy set adding the Guardian wrapper. Recommended when
 * the runtime already had Guardian wired (WOTANN_GUARDIAN=1) and you
 * want to keep its review power while gaining the unified engine
 * surface.
 */
export const BALANCED_STRATEGIES = [
  safetyStrategy,
  faithfulnessStrategy,
  formatStrategy,
  guardianWrapperStrategy,
] as const;

/**
 * Persistence policy — Comet "don't give up" pattern.
 *
 * WHAT
 *   When an agent task fails, classical loops either retry the SAME
 *   prompt (often producing the same failure) or give up immediately.
 *   Comet's "persistence" pattern reframes the prompt and escalates the
 *   context budget on each retry, then gives up after a bounded number
 *   of reframes.
 *
 * THIS MODULE
 *   Pure-data implementation of that pattern. `nextStrategy` is a
 *   total function: given the failure count, the last attempt, and a
 *   policy, it returns either a {reframedPrompt, escalatedContext}
 *   pair (continue) or a {giveUp: true, reason} record (stop).
 *
 *   No I/O. No timers. No mutation. The caller threads the returned
 *   strategy back into its retry loop. A future PR can wire an LLM-
 *   backed reframer into `reframer` (currently a deterministic
 *   structural rewrite that prepends prior-failure context).
 *
 * REFERENCE
 *   Round 58 competitor analysis — Comet "don't give up" persistence.
 *   See V9 sprint plan: pure-function persistence policy with default
 *   3 reframes before give-up.
 */

// -- Types -------------------------------------------------------------------

/**
 * Policy parameters governing the persistence loop.
 *
 * `maxReframes` — how many times the prompt is reframed before give-up.
 *                 (3 by default; the canonical Comet number.)
 * `escalateContext` — when true, the context-token budget grows by
 *                 `contextScalePerReframe` on each reframe.
 * `contextScalePerReframe` — multiplicative growth factor (1.5 by default).
 */
export interface PersistencePolicy {
  readonly maxReframes: number;
  readonly escalateContext: boolean;
  readonly contextScalePerReframe: number;
}

/**
 * Default policy: 3 reframes, escalate context, 1.5x growth.
 */
export const DEFAULT_PERSISTENCE_POLICY: PersistencePolicy = Object.freeze({
  maxReframes: 3,
  escalateContext: true,
  contextScalePerReframe: 1.5,
});

/**
 * Snapshot of the last failed attempt — enough context to reframe.
 */
export interface LastTaskAttempt {
  readonly prompt: string;
  readonly error: string;
  readonly contextTokens: number;
}

/**
 * Continue-with-reframe outcome.
 */
export interface ContinueOutcome {
  readonly giveUp: false;
  readonly reframedPrompt: string;
  readonly escalatedContext: number;
  readonly reframeIndex: number;
}

/**
 * Give-up outcome with structured reason.
 */
export interface GiveUpOutcome {
  readonly giveUp: true;
  readonly reason: "max-reframes-exceeded" | "invalid-policy";
  readonly attemptedReframes: number;
}

export type StrategyOutcome = ContinueOutcome | GiveUpOutcome;

// -- Pure helpers ------------------------------------------------------------

/**
 * Reframe a prompt by prepending the prior-failure narrative. Pure;
 * structural; deterministic. A future PR can swap this for an LLM-
 * backed reframer (the signature stays the same).
 */
export function reframePrompt(last: LastTaskAttempt, attempt: number): string {
  const header = `# Retry attempt ${attempt}\n\nPrior attempt failed with: ${last.error}\n\nReframe approach and try again.\n\n---\n\n`;
  return header + last.prompt;
}

/**
 * Compute the escalated context budget for a reframe.
 * Returns a NEW number (no mutation).
 */
export function escalateContext(
  baseTokens: number,
  policy: PersistencePolicy,
  reframeIndex: number,
): number {
  if (!policy.escalateContext) return baseTokens;
  const scale = policy.contextScalePerReframe ** reframeIndex;
  return Math.round(baseTokens * scale);
}

/**
 * Check that a policy is well-formed. Returns true on valid policies.
 */
export function isValidPolicy(policy: PersistencePolicy): boolean {
  if (!Number.isFinite(policy.maxReframes)) return false;
  if (policy.maxReframes < 0) return false;
  if (!Number.isFinite(policy.contextScalePerReframe)) return false;
  if (policy.contextScalePerReframe <= 0) return false;
  return true;
}

// -- Main entry point --------------------------------------------------------

/**
 * Decide the next persistence strategy.
 *
 * @param failures   how many failures have occurred so far (1-indexed:
 *                   1 means "first failure, considering retry").
 * @param lastTask   snapshot of the last attempt's prompt and error.
 * @param policy     the persistence policy in effect.
 * @returns          a continue-with-reframe outcome OR a give-up outcome.
 *                   Never throws.
 */
export function nextStrategy(
  failures: number,
  lastTask: LastTaskAttempt,
  policy: PersistencePolicy = DEFAULT_PERSISTENCE_POLICY,
): StrategyOutcome {
  if (!isValidPolicy(policy)) {
    return {
      giveUp: true,
      reason: "invalid-policy",
      attemptedReframes: failures,
    };
  }

  if (failures > policy.maxReframes) {
    return {
      giveUp: true,
      reason: "max-reframes-exceeded",
      attemptedReframes: failures,
    };
  }

  const reframeIndex = failures;
  return {
    giveUp: false,
    reframedPrompt: reframePrompt(lastTask, reframeIndex),
    escalatedContext: escalateContext(lastTask.contextTokens, policy, reframeIndex),
    reframeIndex,
  };
}

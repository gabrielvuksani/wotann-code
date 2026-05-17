/**
 * verifier-scorer — adapter that turns a `VerifierEngine` into the
 * scorer function `iterativeRevise` expects.
 *
 * Why this exists
 * ───────────────
 * `iterativeRevise` (src/intelligence/iterative-revision.ts) accepts an
 * injected `scorer(response) => Promise<number>`. The natural source
 * for that score in WOTANN is the existing VerifierEngine
 * (src/verification/verifier-engine.ts) which already runs multi-
 * strategy aggregation and emits an AggregateVerdict with a 0..1
 * combined score. This adapter bridges the two without coupling
 * either module to the other.
 *
 * Score semantics (mirrors AggregateVerdict.verdict → 0..1)
 *   - 'pass'           → +score (full credit, capped at 1)
 *   - 'needs-revision' → +score * 0.3 (partial credit — the verifier
 *                        sees promise but not enough)
 *   - 'rejected'       → 0 (no credit)
 *   - bypassed=true    → 0.5 (sampler skip is neutral)
 *
 * The partial credit for 'needs-revision' is load-bearing: without
 * it, the iterative-revision loop's no-improvement patience would
 * fire too eagerly on near-misses.
 *
 * Quality bars
 *   - QB#1 immutability: no module-level state.
 *   - QB#3 honest stub: judge throws → score 0.5 (neutral) so the
 *     loop doesn't auto-reject on verifier outage.
 *   - QB#7 per-call state: factory pattern returns a fresh closure.
 */

import type { VerifierEngine, VerificationArtifact } from "../verification/types.js";

export interface VerifierScorerOptions {
  readonly engine: VerifierEngine;
  /** Original user task. Threads through onto each artifact. */
  readonly userTask: string;
  readonly sessionId: string;
  /** Optional turn-id prefix; index appended per scorer call. */
  readonly turnIdPrefix?: string;
  /** Optional active model id — drives the small-model sampling bump. */
  readonly modelId?: string;
}

/**
 * Build a scorer function that turns a candidate response into a
 * 0..1 score by running it through the supplied VerifierEngine.
 * The returned function can be passed directly to `iterativeRevise`.
 */
export function createVerifierScorer(
  opts: VerifierScorerOptions,
): (response: string) => Promise<number> {
  let attempt = 0;
  const turnIdPrefix = opts.turnIdPrefix ?? `iterrev-${opts.sessionId}`;

  return async (response: string): Promise<number> => {
    attempt += 1;
    const artifact: VerificationArtifact = {
      userTask: opts.userTask,
      primaryResponse: response,
      sessionId: opts.sessionId,
      turnId: `${turnIdPrefix}-${attempt}`,
      ...(opts.modelId !== undefined ? { modelId: opts.modelId } : {}),
    };

    // shouldVerify returns false when the sampler skips this turn;
    // in iterative-revision we always want SOME score, so treat
    // skipped as neutral.
    if (!opts.engine.shouldVerify(artifact)) {
      return 0.5;
    }

    try {
      const verdict = await opts.engine.judge(artifact);
      if (verdict.bypassed) return 0.5;
      switch (verdict.verdict) {
        case "pass":
          return clamp01(verdict.score);
        case "needs-revision":
          return clamp01(verdict.score * 0.3);
        case "rejected":
          return 0;
        default:
          // Exhaustive switch over the VerifierVerdict union. Any new
          // variant should compile-error here; until then 0.5 is the
          // honest neutral fallback.
          return 0.5;
      }
    } catch {
      // QB#3 honest stub — verifier outage shouldn't auto-reject
      // the iterative-revision attempt.
      return 0.5;
    }
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

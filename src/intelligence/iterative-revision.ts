/**
 * iterative-revision — sequential refine-and-rescore loop for
 * small-model amplification.
 *
 * Evidence base
 * ─────────────
 * DeepMind/Berkeley (arXiv:2408.03314) showed iterative revision +
 * a process reward model gives small models the equivalent of 14×
 * more parameters on MATH (+27.8pp easy, +19.1pp hard). Hugging Face
 * replicated this — Llama-3.2-1B-Instruct beat Llama-3.1-8B-Instruct
 * with PRM-guided iterative search.
 *
 * This module is the iterative-revision HALF of that result — the
 * sequential refine loop, parameterised by an injected scorer so
 * callers can plug in self-rate, a verifier model, test-pass count,
 * or a real PRM when one is available. Keeping the scorer injected
 * makes the module truly provider-agnostic — same code works whether
 * the LLM is a 4B local Gemma or claude-opus-4-7.
 *
 * Why not just best-of-N
 * ──────────────────────
 * BoN samples N candidates from the same prompt and picks the best;
 * the samples are independent. Iterative-revision SEES the score on
 * the previous attempt before generating the next — strictly more
 * information per sample. Empirically: same compute budget,
 * iterative-revision Pareto-dominates BoN on math / code / agentic
 * tasks (DeepMind 2408.03314 §5.2).
 *
 * What this module is NOT
 *   - Not a verifier — the caller injects the scorer. We just drive
 *     the loop.
 *   - Not a provider-specific call — we never call an LLM directly;
 *     the caller injects the `revise` function which presumably does.
 *   - Not a PRM — process reward models score per-step. This loop
 *     scores the final response per revision. A future PRM module
 *     can plug into the same scorer interface.
 *
 * Quality bars
 *   - QB#1 immutability: revision history returned as a frozen array.
 *   - QB#3 honest stub: when the scorer throws, the revision is
 *     dropped (score 0) but the loop continues — never throws to
 *     caller.
 *   - QB#6 honest fallback: zero revisions returns the initial
 *     response unchanged with stopReason: "no-revisions".
 *   - QB#7 per-call state: factory pattern; every call gets its own
 *     history array.
 */

// ── Public types ──────────────────────────────────────────────────────────

export interface RevisionAttempt {
  /** 0 for initial response; 1+ for successive revisions. */
  readonly index: number;
  readonly response: string;
  /** Score returned by the injected scorer. NaN-safe range; higher is better. */
  readonly score: number;
  /** Wall-clock milliseconds to score + revise this attempt. */
  readonly durationMs: number;
  /** Set when the scorer threw — surfaced for /doctor / observability. */
  readonly scorerError?: string;
}

export interface IterativeRevisionResult {
  /** Best-scoring response across all attempts (initial + revisions). */
  readonly finalResponse: string;
  readonly finalScore: number;
  /** Full history: index 0 is the initial, 1+ are revisions, oldest→newest. */
  readonly attempts: readonly RevisionAttempt[];
  /** Why the loop stopped. */
  readonly stopReason:
    | "max-revisions"
    | "early-stop"
    | "no-improvement"
    | "no-revisions"
    | "revise-error";
  /** Total wall-clock for the full loop. */
  readonly totalDurationMs: number;
}

export interface IterativeRevisionInput {
  /** Initial model response — typically from the primary LLM turn. */
  readonly initialResponse: string;
  /** Original task; revisers receive it so they can re-anchor. */
  readonly task: string;
  /** Score a candidate response. Higher is better. Range is up to the caller. */
  readonly scorer: (response: string) => Promise<number>;
  /**
   * Produce a NEW response given the current best, its score, and the task.
   * Throws on hard failure; the loop catches and stops with `revise-error`.
   */
  readonly revise: (args: {
    readonly currentBest: string;
    readonly currentScore: number;
    readonly task: string;
    readonly attempt: number;
  }) => Promise<string>;
  /** Cap on revisions. Default 3 (initial + 3 revisions = 4 LLM calls). */
  readonly maxRevisions?: number;
  /**
   * Stop early when a revision lands at or above this score. Default
   * Infinity (no early stop). Common values: 1.0 for normalised
   * 0–1 scorers; 10 for 1–10 self-rate scales.
   */
  readonly earlyStopScore?: number;
  /**
   * Stop when this many consecutive revisions fail to beat the
   * best-so-far. Default 2.
   */
  readonly patience?: number;
  /** Deterministic clock for tests. Defaults to Date.now. */
  readonly now?: () => number;
}

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * Score safely — if the scorer throws or returns non-finite, treat as
 * NaN and surface the error on the attempt. The loop's downstream best-
 * tracking treats NaN as "worse than every finite score" so a bad
 * scorer call doesn't poison the result.
 */
async function scoreSafe(
  scorer: (response: string) => Promise<number>,
  response: string,
): Promise<{ readonly score: number; readonly error?: string }> {
  try {
    const v = await scorer(response);
    if (!Number.isFinite(v)) {
      return { score: Number.NEGATIVE_INFINITY, error: "scorer returned non-finite" };
    }
    return { score: v };
  } catch (err) {
    return {
      score: Number.NEGATIVE_INFINITY,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Run the iterative-revision loop. Always returns; never throws to
 * caller. Even when revise() fails on attempt N, the result captures
 * whatever was reached and stopReason explains why.
 */
export async function iterativeRevise(
  input: IterativeRevisionInput,
): Promise<IterativeRevisionResult> {
  const now = input.now ?? (() => Date.now());
  const maxRevisions = Math.max(0, input.maxRevisions ?? 3);
  const earlyStopScore = input.earlyStopScore ?? Number.POSITIVE_INFINITY;
  const patience = Math.max(1, input.patience ?? 2);

  const startedAt = now();
  const attempts: RevisionAttempt[] = [];

  // Score the initial response first — it sets the baseline to beat.
  const initStart = now();
  const initScored = await scoreSafe(input.scorer, input.initialResponse);
  attempts.push({
    index: 0,
    response: input.initialResponse,
    score: initScored.score,
    durationMs: now() - initStart,
    ...(initScored.error !== undefined ? { scorerError: initScored.error } : {}),
  });

  // Best-so-far tracking. `best` is always a finite-or-NEG_INF score.
  let best = attempts[0]!;
  let stopReason: IterativeRevisionResult["stopReason"] = "no-revisions";

  if (maxRevisions === 0) {
    return finalize(input, attempts, best, "no-revisions", now() - startedAt);
  }

  // Did the initial already pass the early-stop threshold? Skip
  // revisions entirely.
  if (Number.isFinite(best.score) && best.score >= earlyStopScore) {
    return finalize(input, attempts, best, "early-stop", now() - startedAt);
  }

  let consecutiveNoImprovement = 0;

  for (let i = 1; i <= maxRevisions; i++) {
    const turnStart = now();

    let nextResponse: string;
    try {
      nextResponse = await input.revise({
        currentBest: best.response,
        currentScore: best.score,
        task: input.task,
        attempt: i,
      });
    } catch {
      stopReason = "revise-error";
      break;
    }

    const scored = await scoreSafe(input.scorer, nextResponse);
    const attempt: RevisionAttempt = {
      index: i,
      response: nextResponse,
      score: scored.score,
      durationMs: now() - turnStart,
      ...(scored.error !== undefined ? { scorerError: scored.error } : {}),
    };
    attempts.push(attempt);

    // Track best-so-far. Use `>` so ties don't disrupt the patience
    // counter (i.e. a tied revision doesn't reset).
    if (attempt.score > best.score) {
      best = attempt;
      consecutiveNoImprovement = 0;
    } else {
      consecutiveNoImprovement += 1;
    }

    // Early stop on threshold hit.
    if (Number.isFinite(best.score) && best.score >= earlyStopScore) {
      stopReason = "early-stop";
      break;
    }

    // Patience hit — N consecutive revisions failed to improve.
    if (consecutiveNoImprovement >= patience) {
      stopReason = "no-improvement";
      break;
    }

    // Hit the revision cap?
    if (i === maxRevisions) {
      stopReason = "max-revisions";
    }
  }

  return finalize(input, attempts, best, stopReason, now() - startedAt);
}

function finalize(
  _input: IterativeRevisionInput,
  attempts: RevisionAttempt[],
  best: RevisionAttempt,
  stopReason: IterativeRevisionResult["stopReason"],
  totalDurationMs: number,
): IterativeRevisionResult {
  return Object.freeze({
    finalResponse: best.response,
    finalScore: best.score,
    attempts: Object.freeze(attempts.slice()) as readonly RevisionAttempt[],
    stopReason,
    totalDurationMs,
  });
}

/**
 * Symphony Conductor — port of the OpenAI Symphony
 * (https://github.com/openai/symphony) parallel-performer pattern.
 *
 * WHAT
 *   A typed `Conductor` fans out a single `query` to N typed `Performer`s
 *   in parallel, collects scored answers, and picks a winner. The
 *   tie-breaker and scoring rules are caller-supplied so the primitive
 *   is provider-agnostic.
 *
 * WHY
 *   Symphony's design separates "who answers" (Performer) from "how do
 *   we judge answers" (Conductor scoring). WOTANN already has Council
 *   (n-of-m majority) and Arena (head-to-head). Symphony is the missing
 *   "fan-out, score, pick" shape — strictly simpler than Council and
 *   strictly typed in both directions (input = query, output = winner).
 *
 * QUALITY BARS
 *   QB #6  honest envelopes — `conduct` returns a discriminated union;
 *          a Performer that throws becomes a per-result error and does
 *          not contaminate other Performers' results.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 *   QB #19 every type is consumed by at least one exported function;
 *          no zombie types.
 */

// ── Types ─────────────────────────────────────────────────

/** A single performer that can answer a typed query. */
export interface Performer<TQuery, TAnswer> {
  readonly id: string;
  readonly perform: (query: TQuery) => Promise<TAnswer> | TAnswer;
}

/** A scored result from one Performer. */
export interface ScoredResult<TAnswer> {
  readonly performerId: string;
  readonly answer: TAnswer | null;
  readonly score: number;
  readonly error: string | null;
}

/** A scoring function — caller-supplied so policy lives outside this module. */
export type ScoreFn<TQuery, TAnswer> = (query: TQuery, answer: TAnswer) => number;

/** Outcome of a conduct() call. */
export type ConductOutcome<TAnswer> =
  | {
      readonly ok: true;
      readonly winnerId: string;
      readonly winningAnswer: TAnswer;
      readonly winningScore: number;
      readonly results: readonly ScoredResult<TAnswer>[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly results: readonly ScoredResult<TAnswer>[];
    };

export interface ConductOptions<TQuery, TAnswer> {
  readonly score: ScoreFn<TQuery, TAnswer>;
  /** Optional minimum score for a winner. Below this, returns ok:false. */
  readonly minScore?: number;
}

// ── Conductor ─────────────────────────────────────────────

/**
 * Run a query in parallel across all performers, score each answer,
 * and pick the highest-scoring one. Ties resolve to the FIRST in
 * insertion order — a deterministic, predictable rule.
 */
export async function conduct<TQuery, TAnswer>(
  performers: readonly Performer<TQuery, TAnswer>[],
  query: TQuery,
  options: ConductOptions<TQuery, TAnswer>,
): Promise<ConductOutcome<TAnswer>> {
  if (performers.length === 0) {
    return { ok: false, error: "No performers", results: [] };
  }

  // Wrap `p.perform(query)` in `Promise.resolve().then(...)` so a
  // SYNCHRONOUS throw becomes a rejected promise — otherwise it would
  // bubble through `performers.map()` and skip allSettled entirely.
  const settled = await Promise.allSettled(
    performers.map((p) => Promise.resolve().then(() => p.perform(query))),
  );

  const results: ScoredResult<TAnswer>[] = settled.map((s, i) => {
    const performer = performers[i];
    const performerId = performer ? performer.id : `<missing-${i}>`;
    if (s.status === "rejected") {
      const reason = s.reason as unknown;
      return {
        performerId,
        answer: null,
        score: Number.NEGATIVE_INFINITY,
        error: reason instanceof Error ? reason.message : String(reason),
      };
    }
    let score: number;
    try {
      score = options.score(query, s.value);
    } catch (err) {
      return {
        performerId,
        answer: s.value,
        score: Number.NEGATIVE_INFINITY,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return { performerId, answer: s.value, score, error: null };
  });

  const minScore = options.minScore ?? Number.NEGATIVE_INFINITY;

  // Pick the first highest-scoring success. `noUncheckedIndexedAccess`
  // requires us to guard the running winner.
  let winner: ScoredResult<TAnswer> | null = null;
  for (const r of results) {
    if (r.error !== null || r.answer === null) continue;
    if (r.score < minScore) continue;
    if (winner === null || r.score > winner.score) {
      winner = r;
    }
  }

  if (winner === null || winner.answer === null) {
    return {
      ok: false,
      error: "No performer produced an acceptable answer",
      results,
    };
  }

  return {
    ok: true,
    winnerId: winner.performerId,
    winningAnswer: winner.answer,
    winningScore: winner.score,
    results,
  };
}

/**
 * Convenience scorer: longer answer wins. Useful for prose tasks where
 * "most thorough" is a reasonable proxy.
 */
export function scoreByLength(_q: unknown, answer: unknown): number {
  if (typeof answer === "string") return answer.length;
  if (Array.isArray(answer)) return answer.length;
  return 0;
}

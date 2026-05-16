/**
 * Investigate Gate — port of gstack's `/investigate` "no fix without
 * investigation" pattern.
 *
 * Hard rule: before applying any fix, the agent must produce (a) the
 * problem statement, (b) at least one hypothesis, and (c) at least as
 * much evidence as it has hypotheses. The gate is a pure function — no
 * disk, no network, no exceptions for "best effort" — failures are
 * explicit because the whole point is to refuse degradation.
 *
 * Three failure modes:
 *   1. InvestigationRequiredError — zero hypotheses; thrown synchronously
 *      because this is a "you didn't even try" signal, not a soft warning.
 *   2. Soft fail — fewer pieces of evidence than hypotheses; returned as
 *      `{ ok: false, reason }`. Caller decides whether to escalate.
 *   3. Hypothesis-bombing — too many bare hypotheses with no specifics;
 *      detected via min hypothesis length. Also a soft fail.
 *
 * The output is intentionally `Result<T, E>`-shaped (ok | reason). This
 * matches WOTANN's idiom of "return typed failures, don't throw for
 * expected control flow."
 *
 * Quality bars:
 *   - QB#6: never silently passes; soft-fail is always a reason string.
 *   - QB#7: pure function — no shared state.
 */

// ── Types ─────────────────────────────────────────────────

export interface InvestigationInput {
  readonly problem: string;
  readonly hypotheses: readonly string[];
  readonly evidence: readonly string[];
}

export type InvestigateResult =
  | { readonly ok: true; readonly summary: string }
  | { readonly ok: false; readonly reason: string };

export class InvestigationRequiredError extends Error {
  override readonly name = "InvestigationRequiredError" as const;
  constructor(message: string) {
    super(message);
  }
}

// ── Configurable knobs ────────────────────────────────────

export interface InvestigateGateOptions {
  /**
   * Minimum number of evidence items per hypothesis. Default 1 — one
   * piece of evidence per hypothesis. Raise for higher-stakes fixes.
   */
  readonly minEvidencePerHypothesis?: number;
  /**
   * Minimum length of each hypothesis string (chars). Catches bare
   * one-word stabs like "memory" or "race". Default 12.
   */
  readonly minHypothesisLength?: number;
  /**
   * Minimum length of each evidence string. Default 8.
   */
  readonly minEvidenceLength?: number;
}

const DEFAULT_MIN_EV_PER_HYP = 1;
const DEFAULT_MIN_HYP_LEN = 12;
const DEFAULT_MIN_EV_LEN = 8;

// ── Gate ──────────────────────────────────────────────────

/**
 * Pre-fix gate. Throws InvestigationRequiredError when there is no
 * investigation at all (zero hypotheses); returns a soft-fail
 * {ok:false, reason} when there is partial investigation but not enough
 * to justify a fix.
 */
export function investigateGate(
  input: InvestigationInput,
  options: InvestigateGateOptions = {},
): InvestigateResult {
  const minEvidencePerHypothesis = options.minEvidencePerHypothesis ?? DEFAULT_MIN_EV_PER_HYP;
  const minHypothesisLength = options.minHypothesisLength ?? DEFAULT_MIN_HYP_LEN;
  const minEvidenceLength = options.minEvidenceLength ?? DEFAULT_MIN_EV_LEN;

  if (typeof input.problem !== "string" || input.problem.trim().length === 0) {
    return {
      ok: false,
      reason: "Problem statement is missing or empty",
    };
  }

  if (input.hypotheses.length === 0) {
    throw new InvestigationRequiredError(
      `Cannot apply fix without any hypothesis for problem: "${input.problem.slice(0, 80)}". ` +
        `Generate at least one candidate root cause before proposing a fix.`,
    );
  }

  // Reject bare one-word hypotheses.
  const shallowHypotheses = input.hypotheses.filter((h) => h.trim().length < minHypothesisLength);
  if (shallowHypotheses.length > 0) {
    return {
      ok: false,
      reason:
        `${shallowHypotheses.length} hypothesis/hypotheses are too short (<${minHypothesisLength} chars). ` +
        `Each hypothesis must describe a specific candidate root cause, not a single word.`,
    };
  }

  const requiredEvidence = input.hypotheses.length * minEvidencePerHypothesis;
  if (input.evidence.length < requiredEvidence) {
    return {
      ok: false,
      reason:
        `Need at least ${requiredEvidence} pieces of evidence ` +
        `(${minEvidencePerHypothesis} per hypothesis × ${input.hypotheses.length} hypotheses); ` +
        `got ${input.evidence.length}.`,
    };
  }

  // Reject shallow evidence too.
  const shallowEvidence = input.evidence.filter((e) => e.trim().length < minEvidenceLength);
  if (shallowEvidence.length > 0) {
    return {
      ok: false,
      reason:
        `${shallowEvidence.length} evidence item(s) are too short (<${minEvidenceLength} chars). ` +
        `Each piece of evidence must reference a specific observation, file, log, or test result.`,
    };
  }

  return {
    ok: true,
    summary:
      `Investigated "${input.problem.slice(0, 60)}": ` +
      `${input.hypotheses.length} hypothesis/hypotheses backed by ${input.evidence.length} evidence item(s).`,
  };
}

/**
 * Convenience wrapper that throws on soft-fail too. Use this when the
 * caller cannot meaningfully degrade — e.g. an automated fix pipeline
 * where "soft fail" must become a hard stop.
 */
export function investigateGateOrThrow(
  input: InvestigationInput,
  options?: InvestigateGateOptions,
): string {
  const result = investigateGate(input, options);
  if (!result.ok) {
    throw new InvestigationRequiredError(result.reason);
  }
  return result.summary;
}

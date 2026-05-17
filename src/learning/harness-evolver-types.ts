/**
 * Type surface for the Meta-Harness Evolver.
 *
 * The evolver orchestrates three existing modules:
 *   - src/learning/gepa-optimizer.ts (genetic search)
 *   - src/evals/g-eval.ts            (scoring)
 *   - src/intelligence/micro-eval.ts (smoke-check)
 *
 * It evolves the AmplifierConfig for a given model+tier against a
 * corpus of historical task traces (prompt, expected, actual) and
 * persists the best configuration as an override.
 *
 * Quality bars
 *   - QB#1 immutability: HarnessEvolverResult is frozen
 *   - QB#6 honest fallback: result reports baseline when no lift found
 *   - QB#7 per-call state: no module-level cache; all deps injected
 */

import type { AmplifierConfig } from "../intelligence/amplifier.js";
import type { ModelSizeTier } from "../providers/model-size-classifier.js";

// ── Trace corpus ──────────────────────────────────────────────────────────

/**
 * One historical task trace. Used as the evaluation substrate for an
 * AmplifierConfig candidate — the evaluator decides how well the
 * config would have handled this sample.
 */
export interface TraceSample {
  /** Stable identifier for this trace (used as cache key + audit). */
  readonly id: string;
  /** The user prompt that triggered the task. */
  readonly prompt: string;
  /** The ideal response (gold-standard). */
  readonly expected: string;
  /** The response the harness actually produced. */
  readonly actual: string;
  /**
   * Optional weight — heavier samples contribute proportionally more
   * to the aggregate fitness score. Default 1.
   */
  readonly weight?: number;
}

// ── Evaluation contract ───────────────────────────────────────────────────

/**
 * A score for a single (config, sample) pair. Higher = better. The
 * range is unconstrained but should be consistent across calls so the
 * GEPA optimizer can compare aggregates meaningfully.
 */
export interface EvalScore {
  /** Numeric fitness in [0, 1] by convention; finite required. */
  readonly score: number;
  /** Optional reasoning for audit logs (truncated). */
  readonly reasoning?: string;
}

/** Evaluates a single AmplifierConfig against a single trace sample. */
export type AmplifierEvaluator = (
  config: AmplifierConfig,
  sample: TraceSample,
) => Promise<EvalScore>;

/**
 * Produces N variants of a parent config. Typical mutation: flip 1-2
 * boolean flags + bump reasoningBudgetMultiplier by ±0.1. The mutator
 * is injected so callers can plug in LLM-driven or heuristic variants.
 */
export type AmplifierMutator = (
  parent: AmplifierConfig,
  count: number,
) => Promise<readonly AmplifierConfig[]>;

/**
 * Smoke-check a candidate AmplifierConfig. The evolver REJECTS any
 * candidate whose smoke check fails — winning fitness alone isn't
 * sufficient; the config must also pass the existing micro-eval suite
 * so we don't ship a broken override.
 */
export type AmplifierSmokeChecker = (
  config: AmplifierConfig,
) => Promise<{ readonly passed: boolean; readonly reason?: string }>;

// ── Input + output ────────────────────────────────────────────────────────

/** Input to a single evolution run. All deps injected; no I/O inside. */
export interface HarnessEvolverInput {
  /** The current AmplifierConfig for this model. Used as seed + control. */
  readonly baselineConfig: AmplifierConfig;
  /** Model id (e.g. "qwen2.5-coder:7b"). Used for audit; no I/O. */
  readonly modelId: string;
  /** Pre-classified tier. Caller does the classification. */
  readonly tier: ModelSizeTier;
  /** Historical traces to score against. Empty corpus → returns baseline. */
  readonly traceCorpus: readonly TraceSample[];
  /** Per-(config, sample) scorer. Typically a G-Eval call. */
  readonly evaluator: AmplifierEvaluator;
  /** Per-parent variant generator. */
  readonly mutator: AmplifierMutator;
  /** Smoke check the winning candidate before returning. */
  readonly smokeCheck: AmplifierSmokeChecker;
  /** GEPA max generations. Default 8. */
  readonly maxGenerations?: number;
  /** GEPA population size per generation. Default 6. */
  readonly populationSize?: number;
  /** GEPA early-stop patience. Default 3. */
  readonly patience?: number;
  /** GEPA mutations per parent per generation. Default 2. */
  readonly mutationsPerParent?: number;
  /**
   * Lift threshold — accept the new best ONLY when its fitness exceeds
   * the baseline by this delta. Default 0.01 (1pp). Set to 0 to accept
   * any improvement.
   */
  readonly minLiftDelta?: number;
  /** Optional progress callback per generation. */
  readonly onGeneration?: (gen: number, bestSoFar: AmplifierConfig, bestScore: number) => void;
  /** Inject random generator for deterministic tests. Default Math.random. */
  readonly random?: () => number;
}

/**
 * The outcome of one evolution run. ALWAYS frozen so callers can't
 * mutate the historical record they cached for an audit log.
 *
 * `best` is the AmplifierConfig the caller should adopt — either the
 * winning candidate (when lift was found AND smoke passed) or the
 * baseline (every other case, including smoke-fail).
 */
export interface HarnessEvolverResult {
  /** The config to adopt. Always frozen. */
  readonly best: AmplifierConfig;
  /** Score for the baseline config (averaged across the corpus). */
  readonly baselineScore: number;
  /** Score for the chosen `best`. Equal to baselineScore when no lift. */
  readonly bestScore: number;
  /** bestScore - baselineScore. May be 0 (baseline returned) or negative when corpus is empty. */
  readonly liftDelta: number;
  /** Number of GEPA generations actually run (0 when corpus is empty). */
  readonly generationsRun: number;
  /** True when the optimizer found a candidate that beat the threshold AND passed smoke. */
  readonly converged: boolean;
  /** True if the winning candidate was rejected by the smoke check. */
  readonly smokeRejected: boolean;
  /** True if the corpus was empty — the run is a no-op and baseline is returned. */
  readonly corpusEmpty: boolean;
  /** Model id this evolution targeted (echoed for audit). */
  readonly modelId: string;
  /** Tier this evolution targeted (echoed for audit). */
  readonly tier: ModelSizeTier;
}

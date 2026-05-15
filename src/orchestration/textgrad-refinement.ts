/**
 * TextGrad refinement helper for the autonomous loop.
 *
 * WIRE: this module wraps `optimizeTextGrad` (src/optimize/textgrad-optimizer.ts)
 * with WOTANN-specific defaults so the autonomous loop can opt into an
 * optional refinement pass without modifying `src/orchestration/autonomous.ts`
 * directly. Other agents may have autonomous.ts open or it was recently
 * edited for SOP/elo wires, so we expose the helper here and let autonomous
 * import it later via a config flag.
 *
 * Defaults chosen for WOTANN's "fast loop, honest abstention" stance:
 *   - maxIterations: 3 (autonomous-loop refinement should be a tight pass,
 *     not a full optimization run; 3 matches the run-3-times convergence
 *     heuristic used in elo-tournament + critic-rerank)
 *   - learningRate: 0.4 (slightly below the global DEFAULT_LEARNING_RATE
 *     of 0.5 — autonomous refinement runs on a working solution, so we
 *     prefer minimal nudges over substantial rewrites)
 *   - abstainThreshold: 0.5 (above the optimizer's 0.4 default because a
 *     bad refinement of an already-working solution is worse than no
 *     refinement at all — see Session 2 Quality Bar "honest stubs over
 *     silent success")
 *   - failureThreshold: 0.7 (autonomous loop has already produced something
 *     usable; only flag scores <0.7 as "needs refinement". The optimizer's
 *     0.5 default is too aggressive for a post-success refinement pass)
 *   - stopWhenPerfect: true
 *
 * Telemetry: the caller can pass `onTelemetry` to receive per-iteration
 * progress info plus a final summary record. The summary includes the
 * delta (bestScore - initialScore) so dashboards can chart refinement
 * lift over time.
 *
 * Opt-in by design: this file does NOT import autonomous.ts and is not
 * imported by autonomous.ts in this commit. autonomous.ts can opt in
 * via a config flag in a follow-up commit.
 */

import {
  optimizeTextGrad,
  type TextGradOptimizeConfig,
  type TextGradOptimizeResult,
  type TextGradIterationInfo,
} from "../optimize/textgrad-optimizer.js";
import type { TextGradLlm, TaskInstance } from "../optimize/textgrad-types.js";

/**
 * WOTANN defaults for autonomous-loop refinement.
 *
 * These are TIGHTER than the textgrad-optimizer defaults because the
 * autonomous loop is running ON TOP of an already-working solution.
 */
export const TEXTGRAD_REFINEMENT_DEFAULTS = Object.freeze({
  maxIterations: 3,
  learningRate: 0.4,
  abstainThreshold: 0.5,
  failureThreshold: 0.7,
  stopWhenPerfect: true,
} as const);

/**
 * Telemetry payload emitted at the end of a refinement run.
 */
export interface TextGradRefinementSummary {
  /** Score on the first iteration baseline (before any gradient). */
  readonly initialScore: number;
  /** Score after refinement. */
  readonly bestScore: number;
  /** bestScore - initialScore. Negative means refinement didn't help. */
  readonly delta: number;
  /** Why the loop stopped. */
  readonly stopped: TextGradOptimizeResult["stopped"];
  /** How many gradient iterations actually ran (excludes baseline). */
  readonly iterationsRun: number;
  /** Whether the refinement improved the solution at all. */
  readonly improved: boolean;
}

/**
 * Options accepted by `runTextgradRefinement`.
 *
 * Mirrors the textgrad-optimizer config but exposes only the knobs the
 * autonomous loop should plausibly override.
 */
export interface TextGradRefinementOpts {
  /** The critic LLM. REQUIRED — no provider is hardcoded. */
  readonly criticLlm: TextGradLlm;
  /** Optional editor LLM for rewrite mode. */
  readonly editorLlm?: TextGradLlm;
  /** Override max iterations. Default {@link TEXTGRAD_REFINEMENT_DEFAULTS.maxIterations}. */
  readonly maxIterations?: number;
  /** Override learning rate. Default {@link TEXTGRAD_REFINEMENT_DEFAULTS.learningRate}. */
  readonly learningRate?: number;
  /** Override abstain threshold. Default {@link TEXTGRAD_REFINEMENT_DEFAULTS.abstainThreshold}. */
  readonly abstainThreshold?: number;
  /** Override failure threshold. Default {@link TEXTGRAD_REFINEMENT_DEFAULTS.failureThreshold}. */
  readonly failureThreshold?: number;
  /** Override stop-when-perfect. Default true. */
  readonly stopWhenPerfect?: boolean;
  /** Critic timeout (ms). Forwarded to optimizeTextGrad. */
  readonly criticTimeoutMs?: number;
  /** Per-iteration progress callback. */
  readonly onIteration?: (info: TextGradIterationInfo) => void;
  /** End-of-run summary callback. Emitted exactly once. */
  readonly onTelemetry?: (summary: TextGradRefinementSummary) => void;
  /** Training set the original solution was supposed to handle. */
  readonly trainingSet: readonly TaskInstance[];
}

/**
 * Run the autonomous loop's optional textgrad refinement pass.
 *
 * The caller supplies:
 *   - `originalSolution`: the working prompt/solution to refine
 *   - `evaluator`: scores an output against a task (0..1)
 *   - `modifier`: runs the prompt+task and returns the actual output
 *
 * Returns the full optimizer result so the autonomous loop can inspect
 * iteration history, not just the final prompt. If refinement didn't
 * improve, the original solution is returned via `bestPrompt` (the
 * optimizer guarantees this: it only updates `bestPrompt` when score
 * strictly improves).
 *
 * Honesty contract (preserved from the underlying optimizer):
 *  - Critic timeouts/garbage → abstain, no fake gradient
 *  - Low-confidence gradient → abstain (threshold 0.5 here, vs optimizer's 0.4)
 *  - Tentative update that hurts mean score → rejected
 *
 * @param originalSolution the prompt to refine
 * @param evaluator scores (output, task) in [0, 1]
 * @param modifier runs the prompt+task and returns the candidate output
 * @param opts refinement options including the critic LLM and training set
 */
export async function runTextgradRefinement(
  originalSolution: string,
  evaluator: (output: string, task: TaskInstance) => Promise<number>,
  modifier: (prompt: string, task: TaskInstance) => Promise<string>,
  opts: TextGradRefinementOpts,
): Promise<TextGradOptimizeResult> {
  if (typeof originalSolution !== "string" || originalSolution.length === 0) {
    throw new Error("runTextgradRefinement: originalSolution must be a non-empty string");
  }
  if (opts.trainingSet.length === 0) {
    throw new Error("runTextgradRefinement: trainingSet must not be empty");
  }

  const config: TextGradOptimizeConfig = {
    initialPrompt: originalSolution,
    trainingSet: opts.trainingSet,
    runAgent: modifier,
    score: evaluator,
    criticLlm: opts.criticLlm,
    maxIterations: opts.maxIterations ?? TEXTGRAD_REFINEMENT_DEFAULTS.maxIterations,
    learningRate: opts.learningRate ?? TEXTGRAD_REFINEMENT_DEFAULTS.learningRate,
    abstainThreshold: opts.abstainThreshold ?? TEXTGRAD_REFINEMENT_DEFAULTS.abstainThreshold,
    failureThreshold: opts.failureThreshold ?? TEXTGRAD_REFINEMENT_DEFAULTS.failureThreshold,
    stopWhenPerfect: opts.stopWhenPerfect ?? TEXTGRAD_REFINEMENT_DEFAULTS.stopWhenPerfect,
    ...(opts.editorLlm ? { editorLlm: opts.editorLlm } : {}),
    ...(opts.criticTimeoutMs !== undefined ? { criticTimeoutMs: opts.criticTimeoutMs } : {}),
    ...(opts.onIteration ? { onIteration: opts.onIteration } : {}),
  };

  const result = await optimizeTextGrad(config);

  if (opts.onTelemetry) {
    const delta = result.bestScore - result.initialScore;
    const summary: TextGradRefinementSummary = {
      initialScore: result.initialScore,
      bestScore: result.bestScore,
      delta,
      stopped: result.stopped,
      iterationsRun: result.iterationsRun,
      improved: delta > 0,
    };
    opts.onTelemetry(summary);
  }

  return result;
}

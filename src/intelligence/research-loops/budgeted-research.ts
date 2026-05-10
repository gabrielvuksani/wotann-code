/**
 * Budgeted Research Loop — autoresearch-style autopilot with hard caps.
 *
 * Inspired by https://github.com/karpathy/autoresearch (research-loop
 * autopilot). The loop runs a sequence of research iterations, each
 * producing intermediate findings, until ANY of three caps is hit:
 *   - max iterations
 *   - wall-clock ms
 *   - USD spend reported by an attached cost reader
 *
 * Even when a cap fires mid-iteration, the loop returns ALL findings
 * gathered so far — never throws away work, never lies that "we ran out
 * of budget" with empty hands. Provider-agnostic: caller injects a step
 * function that owns the actual LLM call.
 *
 * Quality bars:
 *   QB #6  honest stubs — when no step fn is supplied, the loop returns
 *          a single "no-research-runner" finding and ok=false.
 *   QB #7  per-call state — loop owns its caps; no module globals.
 *   QB #14 verification — covered in budgeted-research.test.ts.
 */

// ── Types ──────────────────────────────────────────────

/** A single piece of research output from one iteration. */
export interface Finding {
  readonly iteration: number;
  readonly content: string;
  readonly tookMs: number;
}

export type StopReason =
  | "completed"
  | "max-iterations"
  | "wall-clock-exhausted"
  | "usd-exhausted"
  | "step-error"
  | "no-runner";

/** Per-iteration step input. */
export interface ResearchStepInput {
  readonly query: string;
  readonly iteration: number;
  readonly priorFindings: readonly Finding[];
}

/** Per-iteration step output. May signal `done=true` to short-circuit early. */
export interface ResearchStepOutput {
  readonly content: string;
  readonly done?: boolean;
}

export type ResearchRunner = (input: ResearchStepInput) => Promise<ResearchStepOutput>;

/** Optional cost reader; returns USD-spent so far. Loop polls each iteration. */
export type CostReader = () => number;

export interface BudgetedResearchConfig {
  readonly query: string;
  readonly maxIterations: number;
  readonly maxWallClockMs: number;
  readonly maxUsd?: number;
  readonly runner?: ResearchRunner;
  readonly costReader?: CostReader;
  /** Wall clock now-ms; injectable for deterministic tests. */
  readonly now?: () => number;
  /**
   * Optional path to append a TSV result row per iteration (port from
   * karpathy/autoresearch results.tsv pattern). When set, every kept
   * iteration writes one row to the log. Path is created on first
   * append.
   */
  readonly resultsLogPath?: string;
}

export interface BudgetedResearchResult {
  readonly query: string;
  readonly findings: readonly Finding[];
  readonly stopReason: StopReason;
  readonly elapsedMs: number;
  readonly usdSpent: number;
  readonly ok: boolean;
}

// ── Loop ───────────────────────────────────────────────

/**
 * Run a budgeted research loop.
 * Returns a structured result whether the loop completed naturally,
 * exhausted a cap, or hit a runner error. Pure with respect to its
 * inputs apart from clock + injected runner side effects.
 */
export async function runBudgetedResearch(
  config: BudgetedResearchConfig,
): Promise<BudgetedResearchResult> {
  validateConfig(config);
  const now = config.now ?? Date.now;
  const start = now();
  const findings: Finding[] = [];
  const usdAt = (): number => (config.costReader ? config.costReader() : 0);
  const elapsedAt = (): number => now() - start;

  // No runner → honest stub: report a single "no runner" finding + stop.
  if (!config.runner) {
    return Object.freeze({
      query: config.query,
      findings: Object.freeze<Finding[]>([
        Object.freeze({
          iteration: 0,
          content: "[no-runner] caller did not supply a research runner; cannot proceed",
          tookMs: 0,
        }),
      ]),
      stopReason: "no-runner",
      elapsedMs: elapsedAt(),
      usdSpent: usdAt(),
      ok: false,
    });
  }

  let stopReason: StopReason = "completed";

  for (let i = 0; i < config.maxIterations; i++) {
    // Pre-iteration cap checks.
    if (elapsedAt() >= config.maxWallClockMs) {
      stopReason = "wall-clock-exhausted";
      break;
    }
    if (config.maxUsd !== undefined && usdAt() >= config.maxUsd) {
      stopReason = "usd-exhausted";
      break;
    }

    const iterStart = now();
    const input: ResearchStepInput = {
      query: config.query,
      iteration: i,
      priorFindings: Object.freeze([...findings]),
    };

    let stepOutput: ResearchStepOutput;
    try {
      stepOutput = await config.runner(input);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      findings.push(
        Object.freeze({
          iteration: i,
          content: `[step-error iter=${i}] ${reason}`,
          tookMs: now() - iterStart,
        }),
      );
      stopReason = "step-error";
      break;
    }

    findings.push(
      Object.freeze({
        iteration: i,
        content: stepOutput.content,
        tookMs: now() - iterStart,
      }),
    );

    // Optional TSV log append (autoresearch results.tsv port).
    // Best-effort: a write failure must not abort the research loop.
    if (config.resultsLogPath !== undefined) {
      try {
        const { appendRow } = await import("./results-log.js");
        await appendRow(config.resultsLogPath, {
          timestamp: new Date(now()).toISOString(),
          runId: `${config.query.slice(0, 16)}-i${i}`,
          objective: config.query,
          metric: stepOutput.content.length,
          status: "kept",
          description: stepOutput.content.slice(0, 200),
        });
      } catch {
        // swallow — research continues
      }
    }

    if (stepOutput.done === true) {
      stopReason = "completed";
      break;
    }

    // Post-iteration cap checks (catches caps that flipped during the step).
    if (elapsedAt() >= config.maxWallClockMs) {
      stopReason = "wall-clock-exhausted";
      break;
    }
    if (config.maxUsd !== undefined && usdAt() >= config.maxUsd) {
      stopReason = "usd-exhausted";
      break;
    }

    if (i === config.maxIterations - 1) {
      stopReason = "max-iterations";
    }
  }

  return Object.freeze({
    query: config.query,
    findings: Object.freeze([...findings]),
    stopReason,
    elapsedMs: elapsedAt(),
    usdSpent: usdAt(),
    ok: stopReason !== "step-error",
  });
}

// ── Validation ─────────────────────────────────────────

function validateConfig(config: BudgetedResearchConfig): void {
  if (typeof config.query !== "string" || config.query.length === 0) {
    throw new Error("budgeted-research: query must be non-empty string");
  }
  if (!Number.isInteger(config.maxIterations) || config.maxIterations <= 0) {
    throw new Error("budgeted-research: maxIterations must be positive integer");
  }
  if (!Number.isFinite(config.maxWallClockMs) || config.maxWallClockMs <= 0) {
    throw new Error("budgeted-research: maxWallClockMs must be positive");
  }
  if (config.maxUsd !== undefined && (!Number.isFinite(config.maxUsd) || config.maxUsd < 0)) {
    throw new Error("budgeted-research: maxUsd, when present, must be ≥0");
  }
}

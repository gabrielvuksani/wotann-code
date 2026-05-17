/**
 * RD-Agent — automated research and development loops.
 *
 * Inspired by Microsoft Qlib's RD-Agent: hypothesis -> experiment ->
 * evaluate -> keep/discard. Resurrected from sprint-2 deletion and
 * wired into `src/learning/harness-evolver.ts` as the "research
 * candidate" backend that proposes mutator perturbations for the
 * AmplifierConfig evolution loop.
 *
 * Quality bars
 *   - QB#1 immutability: experiments array stays per-instance; every
 *     returned report is frozen
 *   - QB#6 honest fallback: a failed experiment is recorded with
 *     `result: "discard"` + the error message — never silently dropped
 *   - QB#7 per-call state: callers construct their own RDAgent per run;
 *     no module-level state.
 *   - QB#19 zombie check: `runResearchCandidate` is the public wire used
 *     by harness-evolver.ts so the class is not a getter-only zombie.
 */

// ── Types ────────────────────────────────────────────────

export interface RDExperiment {
  readonly id: string;
  readonly hypothesis: string;
  readonly approach: string;
  readonly status: "pending" | "running" | "evaluating" | "completed" | "failed";
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly metrics: Readonly<Record<string, number>>;
  readonly result: "keep" | "discard" | "inconclusive" | null;
  readonly notes: string;
}

export interface RDConfig {
  readonly maxExperiments: number;
  readonly timeoutMs: number;
  readonly evaluationCriteria: readonly EvaluationCriterion[];
}

export interface EvaluationCriterion {
  readonly name: string;
  readonly metric: string;
  readonly threshold: number;
  readonly direction: "higher_better" | "lower_better";
}

export interface RDReport {
  readonly objective: string;
  readonly experiments: readonly RDExperiment[];
  readonly bestResult: RDExperiment | null;
  readonly totalDurationMs: number;
  readonly improvementPercent: number;
}

// ── RD Agent ─────────────────────────────────────────────

/**
 * Tracks a sequence of hypothesis -> experiment -> evaluate cycles.
 * Each instance is per-objective: a fresh RDAgent for every research
 * run. Two parallel runs never share state (QB#7).
 *
 * The class holds an internal array of experiments because the
 * generator-based loop yields one at a time and the caller decides when
 * to stop. The array is private and the public report freezes a copy.
 */
export class RDAgent {
  private readonly experiments: RDExperiment[] = [];
  private readonly config: RDConfig;
  private readonly clock: () => number;

  constructor(config?: Partial<RDConfig> & { readonly clock?: () => number }) {
    const { clock, ...rest } = config ?? {};
    this.config = {
      maxExperiments: 10,
      timeoutMs: 300_000, // 5 minutes per experiment
      evaluationCriteria: [
        { name: "accuracy", metric: "accuracy", threshold: 0.05, direction: "higher_better" },
        { name: "latency", metric: "latency_ms", threshold: -100, direction: "lower_better" },
      ],
      ...rest,
    };
    this.clock = clock ?? Date.now;
  }

  /**
   * Run an R&D loop on a given objective. Streams experiments as they
   * complete. Caller iterates and stops at will.
   */
  async *runLoop(
    objective: string,
    generateHypothesis: (context: string) => Promise<string>,
    runExperiment: (hypothesis: string) => Promise<Record<string, number>>,
    evaluate: (metrics: Record<string, number>) => "keep" | "discard" | "inconclusive",
  ): AsyncGenerator<RDExperiment> {
    const startTime = this.clock();
    let bestMetrics: Record<string, number> = {};
    let context = `Objective: ${objective}\nPrevious experiments: none`;

    for (let i = 0; i < this.config.maxExperiments; i++) {
      // 1. Generate hypothesis
      const hypothesis = await generateHypothesis(context);

      const experiment: RDExperiment = {
        id: `exp-${this.clock()}-${i}`,
        hypothesis,
        approach: `Experiment ${i + 1}`,
        status: "running",
        startedAt: this.clock(),
        metrics: {},
        result: null,
        notes: "",
      };
      this.experiments.push(experiment);
      yield experiment;

      // 2. Run experiment
      try {
        const metrics = await runExperiment(hypothesis);

        // 3. Evaluate
        const result = evaluate(metrics);

        const completed: RDExperiment = {
          ...experiment,
          status: "completed",
          completedAt: this.clock(),
          metrics,
          result,
          notes:
            result === "keep"
              ? "Improvement found"
              : result === "discard"
                ? "No improvement"
                : "Inconclusive",
        };

        const idx = this.experiments.findIndex((e) => e.id === experiment.id);
        if (idx >= 0) this.experiments[idx] = completed;

        yield completed;

        if (result === "keep") {
          bestMetrics = { ...bestMetrics, ...metrics };
        }
        context = `Objective: ${objective}\nBest metrics so far: ${JSON.stringify(bestMetrics)}\nLast result: ${result} (${JSON.stringify(metrics)})`;
      } catch (err) {
        const failed: RDExperiment = {
          ...experiment,
          status: "failed",
          completedAt: this.clock(),
          result: "discard",
          notes: err instanceof Error ? err.message : "Unknown error",
        };
        const idx = this.experiments.findIndex((e) => e.id === experiment.id);
        if (idx >= 0) this.experiments[idx] = failed;
        yield failed;
      }

      // Check total wall-clock budget. The cap is timeoutMs *
      // maxExperiments — i.e. a sliding budget over the whole run, not
      // per-experiment.
      if (this.clock() - startTime > this.config.timeoutMs * this.config.maxExperiments) break;
    }
  }

  /**
   * Generate a summary report of all experiments. Result is frozen so
   * callers can cache it for audit without worrying about mutation.
   */
  getReport(objective: string): RDReport {
    const completed = this.experiments.filter((e) => e.status === "completed");
    const kept = completed.filter((e) => e.result === "keep");

    const bestResult =
      kept.length > 0
        ? kept.reduce((best, current) => {
            const bestTotal = Object.values(best.metrics).reduce((s, v) => s + v, 0);
            const currentTotal = Object.values(current.metrics).reduce((s, v) => s + v, 0);
            return currentTotal > bestTotal ? current : best;
          })
        : null;

    const firstMetrics = Object.values(this.experiments[0]?.metrics ?? {}).reduce(
      (s, v) => s + v,
      0,
    );
    const lastMetrics = Object.values(bestResult?.metrics ?? {}).reduce((s, v) => s + v, 0);
    const improvement = firstMetrics > 0 ? ((lastMetrics - firstMetrics) / firstMetrics) * 100 : 0;

    return Object.freeze({
      objective,
      experiments: Object.freeze([...this.experiments]),
      bestResult: bestResult ? Object.freeze({ ...bestResult }) : null,
      totalDurationMs: this.experiments.reduce(
        (sum, e) => sum + ((e.completedAt ?? this.clock()) - e.startedAt),
        0,
      ),
      improvementPercent: improvement,
    });
  }

  /**
   * Reset for a new R&D session.
   */
  reset(): void {
    this.experiments.length = 0;
  }

  /**
   * Returns the immutable list of experiments seen so far.
   */
  getExperiments(): readonly RDExperiment[] {
    return Object.freeze([...this.experiments]);
  }
}

// ── Research-candidate adapter ───────────────────────────

/**
 * Hypothesis input for the research-candidate adapter. Each entry is a
 * candidate variant ("flip mandatoryPlanning to false", "raise budget
 * multiplier to 1.5", ...) together with its synthetic metrics from a
 * cheap eval pass.
 */
export interface ResearchCandidate {
  readonly hypothesis: string;
  readonly metrics: Readonly<Record<string, number>>;
}

export interface ResearchCandidateInput {
  readonly objective: string;
  readonly candidates: readonly ResearchCandidate[];
  readonly evaluate?: (metrics: Record<string, number>) => "keep" | "discard" | "inconclusive";
  readonly maxExperiments?: number;
  readonly clock?: () => number;
}

export interface ResearchCandidateResult {
  readonly report: RDReport;
  readonly kept: readonly RDExperiment[];
}

/**
 * High-level adapter used by `harness-evolver.ts`. Feeds a pre-baked
 * list of mutator candidates through the RD loop and returns the kept
 * experiments. This is the live wire point — calling code in
 * `src/learning/harness-evolver.ts` invokes `runResearchCandidate`
 * during the seed-generation step so the AmplifierConfig evolution can
 * pick mutator variants that already cleared a one-shot keep/discard
 * filter.
 *
 * Honest fallback (QB#6): empty candidate list returns a frozen empty
 * report rather than throwing.
 */
export async function runResearchCandidate(
  input: ResearchCandidateInput,
): Promise<ResearchCandidateResult> {
  const { objective, candidates } = input;
  if (candidates.length === 0) {
    const agent = new RDAgent({ maxExperiments: 0 });
    return Object.freeze({
      report: agent.getReport(objective),
      kept: Object.freeze([] as readonly RDExperiment[]),
    });
  }

  const evaluate =
    input.evaluate ??
    ((metrics: Record<string, number>): "keep" | "discard" | "inconclusive" => {
      // Default heuristic: keep iff at least one positive metric.
      const total = Object.values(metrics).reduce((s, v) => s + v, 0);
      return total > 0 ? "keep" : "discard";
    });

  const agentOpts: Partial<RDConfig> & { readonly clock?: () => number } = {
    maxExperiments: input.maxExperiments ?? candidates.length,
  };
  if (input.clock) {
    (agentOpts as { clock?: () => number }).clock = input.clock;
  }
  const agent = new RDAgent(agentOpts);
  let cursor = 0;

  // The agent is configured with maxExperiments = candidates.length so
  // the loop terminates naturally once every candidate has been
  // hypothesized + evaluated. We do NOT break inside the for-await
  // because each loop iteration yields TWICE per candidate (running +
  // completed) and an early break would drop the "completed" event,
  // hiding the keep/discard verdict.
  for await (const _experiment of agent.runLoop(
    objective,
    async () => {
      const c = candidates[cursor]!;
      cursor++;
      return c.hypothesis;
    },
    async (_hypothesis) => {
      // The hypothesis is positionally matched to the candidate at
      // cursor-1 because generateHypothesis runs before runExperiment.
      const c = candidates[cursor - 1]!;
      return { ...c.metrics };
    },
    evaluate,
  )) {
    void _experiment;
  }

  const report = agent.getReport(objective);
  const kept = Object.freeze(report.experiments.filter((e) => e.result === "keep"));
  return Object.freeze({ report, kept });
}

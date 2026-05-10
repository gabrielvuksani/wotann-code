/**
 * sub-recipe-orchestrator — Isolated subagent sessions for nested recipes.
 *
 * Port of the Goose `sub_recipes` pattern with ISOLATION (the existing
 * recipe-runtime.ts shares context with sub-recipes; this module
 * spawns each as an isolated session). The motivation:
 *
 *   When a parent recipe says `sub_recipes: [refactor, test]`, the
 *   refactor sub-recipe should NOT see the parent's local variables;
 *   it should be a CLEAN session that takes only declared inputs and
 *   returns only declared outputs. This is the safety contract that
 *   makes nesting reliable — without it, sub-recipes leak state into
 *   each other and into their parent, producing flaky outcomes.
 *
 * The orchestrator is COMPOSITION + POLICY:
 *   - Spawn each sub-recipe in a fresh context (no parent variables)
 *   - Pass only the declared `with:` inputs
 *   - Run sub-recipes in PARALLEL when their `with:` clauses are
 *     independent (no data dependency between them)
 *   - Materialize sub-recipe outputs back into the parent's named
 *     output bindings
 *   - Track per-subrecipe state (status, duration, error) for
 *     observability
 *
 * The actual recipe execution is delegated to the caller-supplied
 * `runRecipe` function (matches the existing recipe-runtime contract).
 *
 * Quality bars:
 *   - QB#1 immutable: SubRecipeRun + OrchestratorResult readonly + frozen
 *   - QB#3 honest: tagged result; never throws
 *   - QB#7 stateless: caller threads runRecipe; module owns nothing
 *   - QB#11 sibling-site: composes with existing recipe-types.ts
 *   - QB#19 zombie-free: every export has runtime callers via tests
 *
 * Source: github.com/aaif-goose/goose (sub-recipe composition pattern)
 */

// ── Public types ─────────────────────────────────────────────────────

export interface SubRecipeRef {
  /** Sub-recipe identifier — typically a path or registry ID. */
  readonly ref: string;
  /** Inputs to pass to the sub-recipe. */
  readonly with: Readonly<Record<string, unknown>>;
  /** Optional name to bind the sub-recipe's outputs back into the
   *  parent's variable namespace. When omitted, outputs are dropped. */
  readonly bindOutputsTo?: string;
}

export interface RunRecipeFn {
  (ref: string, inputs: Readonly<Record<string, unknown>>): Promise<RunRecipeResult>;
}

export type RunRecipeResult =
  | {
      readonly ok: true;
      readonly outputs: Readonly<Record<string, unknown>>;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly durationMs: number;
    };

export interface SubRecipeRun {
  readonly ref: string;
  readonly status: "ok" | "failed" | "skipped";
  readonly durationMs: number;
  readonly outputs?: Readonly<Record<string, unknown>>;
  readonly error?: string;
  readonly bindOutputsTo?: string;
}

export type DependencyEdge = readonly [from: string, to: string];

export interface OrchestratorResult {
  readonly status: "ok" | "partial" | "failed";
  readonly runs: readonly SubRecipeRun[];
  /**
   * The materialized parent variable bindings — only sub-recipes that
   * declared `bindOutputsTo` and succeeded contribute. Frozen.
   */
  readonly mergedOutputs: Readonly<Record<string, unknown>>;
  readonly totalDurationMs: number;
  /**
   * Stable execution batches (parallel groups). Each batch is a list
   * of sub-recipe refs that ran simultaneously. Useful for visualizing
   * the dependency DAG.
   */
  readonly batches: readonly (readonly string[])[];
}

export interface OrchestratorOptions {
  /**
   * Optional declared dependencies. Each tuple is `[from, to]` meaning
   * "to depends on from". Sub-recipes with no incoming edge run in
   * the first batch; subsequent batches release as their dependencies
   * complete. Pure topological scheduler.
   */
  readonly dependencies?: readonly DependencyEdge[];
  /**
   * Maximum parallelism per batch. Default: Infinity (no cap).
   */
  readonly maxConcurrency?: number;
  /**
   * When true, a single sub-recipe failure aborts subsequent batches
   * and returns `status: "failed"`. Default: false (continue, mark
   * `status: "partial"`).
   */
  readonly stopOnError?: boolean;
}

// ── Topological scheduler ────────────────────────────────────────────

/**
 * Compute execution batches from sub-recipes + dependency edges.
 * Each batch is a list of refs that have all dependencies satisfied
 * by previous batches.
 *
 * Pure: same input → same output. Detects cycles by emitting a
 * partial schedule when no batch can be released.
 */
export function computeBatches(
  subs: readonly SubRecipeRef[],
  deps: readonly DependencyEdge[] = [],
):
  | { readonly ok: true; readonly batches: readonly (readonly string[])[] }
  | { readonly ok: false; readonly error: string; readonly remaining: readonly string[] } {
  const refs = subs.map((s) => s.ref);
  const refSet = new Set(refs);
  const inDegree = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  for (const ref of refs) {
    inDegree.set(ref, 0);
    downstream.set(ref, []);
  }
  for (const [from, to] of deps) {
    if (!refSet.has(from) || !refSet.has(to)) {
      // Ignore edges to/from refs not in the sub-set; the user can have
      // dangling deps if they're testing a subset.
      continue;
    }
    inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
    downstream.get(from)!.push(to);
  }
  const batches: string[][] = [];
  const remaining = new Set(refs);
  while (remaining.size > 0) {
    const batch: string[] = [];
    for (const ref of remaining) {
      if ((inDegree.get(ref) ?? 0) === 0) batch.push(ref);
    }
    if (batch.length === 0) {
      // Cycle: no zero-in-degree node remains.
      return {
        ok: false,
        error: "dependency cycle detected — no remaining sub-recipe has zero in-degree",
        remaining: Object.freeze([...remaining]) as readonly string[],
      };
    }
    for (const ref of batch) {
      remaining.delete(ref);
      for (const ds of downstream.get(ref) ?? []) {
        inDegree.set(ds, (inDegree.get(ds) ?? 1) - 1);
      }
    }
    batches.push(batch);
  }
  return {
    ok: true,
    batches: Object.freeze(
      batches.map((b) => Object.freeze(b.slice()) as readonly string[]),
    ) as readonly (readonly string[])[],
  };
}

// ── Orchestrator ─────────────────────────────────────────────────────

/**
 * Execute a list of sub-recipes via the caller-supplied runRecipe
 * function. Sub-recipes within a batch run in parallel (bounded by
 * maxConcurrency). Sub-recipes in later batches see the merged
 * outputs from prior batches IFF declared via bindOutputsTo.
 */
export async function orchestrateSubRecipes(
  subs: readonly SubRecipeRef[],
  runRecipe: RunRecipeFn,
  options: OrchestratorOptions = {},
): Promise<OrchestratorResult> {
  const start = Date.now();
  const runs: SubRecipeRun[] = [];
  const merged: Record<string, unknown> = {};

  const sched = computeBatches(subs, options.dependencies ?? []);
  if (!sched.ok) {
    return Object.freeze({
      status: "failed",
      runs: Object.freeze(
        sched.remaining.map((ref) =>
          Object.freeze({
            ref,
            status: "skipped" as const,
            durationMs: 0,
            error: sched.error,
          }),
        ),
      ) as readonly SubRecipeRun[],
      mergedOutputs: Object.freeze({}),
      totalDurationMs: Date.now() - start,
      batches: Object.freeze([]) as readonly (readonly string[])[],
    });
  }

  const subByRef = new Map(subs.map((s) => [s.ref, s]));
  const concurrency = options.maxConcurrency ?? Infinity;
  let aborted = false;

  for (const batch of sched.batches) {
    if (aborted) {
      for (const ref of batch) {
        runs.push(
          Object.freeze({
            ref,
            status: "skipped",
            durationMs: 0,
            error: "previous batch failed (stopOnError)",
          }),
        );
      }
      continue;
    }
    // Bounded-parallel execution within the batch.
    for (let i = 0; i < batch.length; i += concurrency) {
      const slice = batch.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        slice.map(async (ref): Promise<SubRecipeRun> => {
          const sub = subByRef.get(ref);
          if (!sub) {
            return Object.freeze({
              ref,
              status: "skipped",
              durationMs: 0,
              error: "ref not in sub-recipe set",
            });
          }
          // ISOLATION: pass ONLY sub.with — no parent state.
          // (The merged outputs from prior batches stay in parent's
          //  binding namespace — they only propagate when the caller
          //  explicitly references them in the next sub-recipe's
          //  `with:` clause.)
          const result = await runRecipe(sub.ref, sub.with);
          if (result.ok) {
            const run: SubRecipeRun = Object.freeze({
              ref,
              status: "ok",
              durationMs: result.durationMs,
              outputs: Object.freeze({ ...result.outputs }),
              ...(sub.bindOutputsTo ? { bindOutputsTo: sub.bindOutputsTo } : {}),
            });
            return run;
          }
          return Object.freeze({
            ref,
            status: "failed",
            durationMs: result.durationMs,
            error: result.error,
            ...(sub.bindOutputsTo ? { bindOutputsTo: sub.bindOutputsTo } : {}),
          });
        }),
      );
      for (const r of batchResults) {
        runs.push(r);
        if (r.status === "ok" && r.bindOutputsTo && r.outputs) {
          merged[r.bindOutputsTo] = r.outputs;
        }
        if (r.status === "failed" && options.stopOnError) {
          aborted = true;
        }
      }
    }
  }

  const failed = runs.some((r) => r.status === "failed");
  const skipped = runs.some((r) => r.status === "skipped");
  const status: OrchestratorResult["status"] = failed
    ? aborted
      ? "failed"
      : "partial"
    : skipped
      ? "partial"
      : "ok";

  return Object.freeze({
    status,
    runs: Object.freeze(runs) as readonly SubRecipeRun[],
    mergedOutputs: Object.freeze({ ...merged }),
    totalDurationMs: Date.now() - start,
    batches: sched.batches,
  });
}

// ── Markdown report ──────────────────────────────────────────────────

export function renderSubRecipeReport(result: OrchestratorResult): string {
  const lines: string[] = [];
  lines.push(`# Sub-Recipe Orchestration — ${result.status}`);
  lines.push("");
  lines.push(`Total duration: ${result.totalDurationMs}ms across ${result.batches.length} batches`);
  lines.push("");
  for (let i = 0; i < result.batches.length; i += 1) {
    lines.push(`## Batch ${i + 1}`);
    for (const ref of result.batches[i] ?? []) {
      const run = result.runs.find((r) => r.ref === ref);
      if (!run) continue;
      const symbol = run.status === "ok" ? "✓" : run.status === "failed" ? "✗" : "·";
      lines.push(
        `- ${symbol} \`${run.ref}\` (${run.durationMs}ms)${run.bindOutputsTo ? ` → \`${run.bindOutputsTo}\`` : ""}${run.error ? ` — ${run.error}` : ""}`,
      );
    }
    lines.push("");
  }
  if (Object.keys(result.mergedOutputs).length > 0) {
    lines.push(`## Merged outputs`);
    for (const [name, value] of Object.entries(result.mergedOutputs)) {
      lines.push(`- \`${name}\`: ${typeof value === "object" ? "(object)" : String(value)}`);
    }
  }
  return lines.join("\n");
}

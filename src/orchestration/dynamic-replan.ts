/**
 * Dynamic re-plan at roadblocks — Devin-style "regenerate plan when N
 * consecutive task failures hit" primitive.
 *
 * Pure functions:
 *   - `shouldReplan(failures, plan, threshold)`: boolean — has the
 *     consecutive-failure tail crossed the replan threshold?
 *   - `regeneratePlan(failures, originalPlan, llmFn?)`: produces a
 *     `RegeneratedPlan`. If `llmFn` is omitted, falls back to a
 *     deterministic "skip-failed-tasks" heuristic — honest fixture
 *     fallback so callers don't need an LLM connection in tests.
 *
 * Quality bars:
 *   QB #6 — failure envelopes are explicit; no thrown control flow.
 *   QB #7 — pure, no module-level state.
 *   QB #13 — no `process.env` reads; LLM is injected.
 */

// ── Types ──────────────────────────────────────────────────

/**
 * Input plan shape. Intentionally minimal — the caller is responsible
 * for adapting their richer plan model to this surface. Re-plan is a
 * primitive, not an orchestrator.
 */
export interface ReplanTask {
  readonly id: string;
  readonly description: string;
  readonly status: "pending" | "active" | "completed" | "failed" | "skipped";
}

export interface ReplanPlan {
  readonly id: string;
  readonly tasks: readonly ReplanTask[];
}

export interface TaskFailure {
  readonly taskId: string;
  readonly reason: string;
  /** Monotonically increasing — more recent failures have higher ts. */
  readonly ts: number;
}

export interface RegeneratedPlan {
  readonly plan: ReplanPlan;
  readonly source: "llm" | "fixture-skip-failed";
  readonly skippedTaskIds: readonly string[];
}

/**
 * Optional LLM callback. The fn returns a new plan derived from the
 * failure history + original plan. Returning `null` triggers the
 * fixture fallback so callers can implement a partial integration that
 * gracefully degrades.
 */
export type ReplanLlmFn = (input: {
  readonly originalPlan: ReplanPlan;
  readonly failures: readonly TaskFailure[];
}) => ReplanPlan | null;

// ── Helpers (pure) ─────────────────────────────────────────

/**
 * Count failures that occurred consecutively at the END of the failure
 * history. We treat "consecutive" temporally — two failures separated
 * by ANY successful task should reset the counter, but the failure
 * stream alone doesn't tell us that. Caller passes in only failures
 * since the last success, so we just count.
 */
function consecutiveTailLength(failures: readonly TaskFailure[]): number {
  return failures.length;
}

// ── Public API ─────────────────────────────────────────────

/**
 * `true` iff `failures` (assumed contiguous since last success) has
 * crossed the threshold AND there is unfinished work in the plan.
 *
 * If the plan has nothing pending, replanning would be theatre — return
 * false even when the threshold is exceeded.
 */
export function shouldReplan(
  failures: readonly TaskFailure[],
  plan: ReplanPlan,
  threshold: number,
): boolean {
  if (threshold <= 0) return false;
  if (consecutiveTailLength(failures) < threshold) return false;
  for (const t of plan.tasks) {
    if (t.status === "pending" || t.status === "active") return true;
  }
  return false;
}

/**
 * Produce a new plan in response to consecutive failures.
 *
 * If `llmFn` is supplied AND returns a non-null plan, we trust it
 * (caller is responsible for sanity-checking LLM output). Otherwise we
 * fall back to a deterministic heuristic: mark the failed tasks as
 * `skipped`, rebuild the plan with a fresh id, and report the source.
 *
 * The fixture fallback is honest: it does NOT invent new tasks — that
 * would be hallucination at the primitive layer. Callers wanting LLM-
 * synthesized recovery work supply `llmFn`.
 */
export function regeneratePlan(
  failures: readonly TaskFailure[],
  originalPlan: ReplanPlan,
  llmFn?: ReplanLlmFn,
): RegeneratedPlan {
  if (llmFn) {
    const llmPlan = llmFn({ originalPlan, failures });
    if (llmPlan !== null) {
      return {
        plan: llmPlan,
        source: "llm",
        skippedTaskIds: skippedFromComparison(originalPlan, llmPlan),
      };
    }
  }
  // Fixture fallback: skip-failed.
  const failedIds = new Set(failures.map((f) => f.taskId));
  const newTasks: ReplanTask[] = originalPlan.tasks.map((t) =>
    failedIds.has(t.id) || t.status === "failed" ? { ...t, status: "skipped" as const } : t,
  );
  return {
    plan: { id: `${originalPlan.id}-replan`, tasks: newTasks },
    source: "fixture-skip-failed",
    skippedTaskIds: Array.from(failedIds),
  };
}

/**
 * Compute task ids present in the original but skipped or absent in the
 * regenerated plan. Used as a self-report for `RegeneratedPlan`.
 */
function skippedFromComparison(original: ReplanPlan, regenerated: ReplanPlan): readonly string[] {
  const newById = new Map(regenerated.tasks.map((t) => [t.id, t]));
  const skipped: string[] = [];
  for (const t of original.tasks) {
    const found = newById.get(t.id);
    if (!found) {
      skipped.push(t.id);
      continue;
    }
    if (found.status === "skipped" && t.status !== "skipped") {
      skipped.push(t.id);
    }
  }
  return skipped;
}

/**
 * Convenience: combine `shouldReplan` + `regeneratePlan` into one call.
 * Returns `null` when no replan is warranted, so callers can keep their
 * existing loop unmodified.
 */
export function maybeReplan(
  failures: readonly TaskFailure[],
  plan: ReplanPlan,
  threshold: number,
  llmFn?: ReplanLlmFn,
): RegeneratedPlan | null {
  if (!shouldReplan(failures, plan, threshold)) return null;
  return regeneratePlan(failures, plan, llmFn);
}

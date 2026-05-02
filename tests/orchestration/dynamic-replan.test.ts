/**
 * Tests for dynamic-replan primitives.
 *
 * Covers shouldReplan thresholds, regeneratePlan with and without an
 * injected LLM, and maybeReplan composition. Tests deliberately avoid
 * `process.env` reads (QB #13) and validate the honest fixture
 * fallback (QB #6 — no hallucinated work).
 */

import { describe, it, expect } from "vitest";

import {
  maybeReplan,
  regeneratePlan,
  shouldReplan,
  type ReplanLlmFn,
  type ReplanPlan,
  type ReplanTask,
  type TaskFailure,
} from "../../src/orchestration/dynamic-replan.js";

function task(id: string, status: ReplanTask["status"]): ReplanTask {
  return { id, description: `task-${id}`, status };
}

function failure(id: string, ts: number): TaskFailure {
  return { taskId: id, reason: `${id}-failed`, ts };
}

const PLAN: ReplanPlan = {
  id: "plan-1",
  tasks: [task("a", "completed"), task("b", "failed"), task("c", "pending")],
};

describe("shouldReplan", () => {
  it("returns false when threshold not crossed", () => {
    expect(shouldReplan([failure("b", 1)], PLAN, 3)).toBe(false);
  });

  it("returns true when failures meet threshold and pending work remains", () => {
    expect(
      shouldReplan([failure("b", 1), failure("d", 2), failure("e", 3)], PLAN, 3),
    ).toBe(true);
  });

  it("returns false when nothing pending even at threshold", () => {
    const drained: ReplanPlan = {
      id: "p",
      tasks: [task("a", "completed"), task("b", "failed")],
    };
    expect(
      shouldReplan([failure("b", 1), failure("c", 2), failure("d", 3)], drained, 3),
    ).toBe(false);
  });

  it("threshold of 0 is rejected as a guard against infinite replan loops", () => {
    expect(shouldReplan([failure("b", 1)], PLAN, 0)).toBe(false);
  });
});

describe("regeneratePlan — fixture fallback", () => {
  it("marks failed tasks as skipped without inventing new work", () => {
    const result = regeneratePlan([failure("b", 1)], PLAN);
    expect(result.source).toBe("fixture-skip-failed");
    const skippedB = result.plan.tasks.find((t) => t.id === "b");
    expect(skippedB?.status).toBe("skipped");
    expect(result.plan.tasks.length).toBe(PLAN.tasks.length);
    expect(result.skippedTaskIds).toContain("b");
  });

  it("produces a new plan id (does not mutate the original)", () => {
    const result = regeneratePlan([failure("b", 1)], PLAN);
    expect(result.plan.id).not.toBe(PLAN.id);
    expect(PLAN.tasks[1]?.status).toBe("failed"); // original untouched
  });
});

describe("regeneratePlan — injected LLM", () => {
  it("uses the LLM-produced plan when fn returns non-null", () => {
    const llmFn: ReplanLlmFn = ({ originalPlan }) => ({
      id: "llm-plan",
      tasks: [...originalPlan.tasks, task("z", "pending")],
    });
    const result = regeneratePlan([failure("b", 1)], PLAN, llmFn);
    expect(result.source).toBe("llm");
    expect(result.plan.id).toBe("llm-plan");
    expect(result.plan.tasks.find((t) => t.id === "z")?.status).toBe("pending");
  });

  it("falls back to fixture when LLM returns null", () => {
    const llmFn: ReplanLlmFn = () => null;
    const result = regeneratePlan([failure("b", 1)], PLAN, llmFn);
    expect(result.source).toBe("fixture-skip-failed");
  });
});

describe("maybeReplan", () => {
  it("returns null when threshold not met", () => {
    expect(maybeReplan([failure("b", 1)], PLAN, 5)).toBeNull();
  });

  it("returns a regenerated plan when threshold met and pending remains", () => {
    const result = maybeReplan(
      [failure("b", 1), failure("c", 2), failure("d", 3)],
      PLAN,
      3,
    );
    expect(result).not.toBeNull();
    expect(result?.source).toBe("fixture-skip-failed");
  });
});

/**
 * DAG Runner tests — plan, run, parallel scheduling, cycle rejection.
 */

import { describe, it, expect } from "vitest";
import {
  computeExecutionPlan,
  runDag,
  type Dag,
  type TaskRunner,
} from "../../src/orchestration/dag-runner.js";

const LINEAR: Dag = {
  tasks: [
    { id: "a", type: "noop", deps: [] },
    { id: "b", type: "noop", deps: ["a"] },
    { id: "c", type: "noop", deps: ["b"] },
  ],
};

const DIAMOND: Dag = {
  tasks: [
    { id: "root", type: "noop", deps: [] },
    { id: "left", type: "noop", deps: ["root"] },
    { id: "right", type: "noop", deps: ["root"] },
    { id: "join", type: "noop", deps: ["left", "right"] },
  ],
};

describe("dag-runner.computeExecutionPlan", () => {
  it("plans linear chain into 3 single-task waves", () => {
    const r = computeExecutionPlan(LINEAR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.waves).toEqual([["a"], ["b"], ["c"]]);
  });

  it("plans diamond into root / parallel / join waves", () => {
    const r = computeExecutionPlan(DIAMOND);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.waves[0]).toEqual(["root"]);
    expect(r.plan.waves[1]).toEqual(["left", "right"]);
    expect(r.plan.waves[2]).toEqual(["join"]);
  });

  it("rejects cycles", () => {
    const cyclic: Dag = {
      tasks: [
        { id: "a", type: "x", deps: ["b"] },
        { id: "b", type: "x", deps: ["a"] },
      ],
    };
    const r = computeExecutionPlan(cyclic);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("cycle detected");
  });

  it("rejects unknown deps", () => {
    const bad: Dag = {
      tasks: [{ id: "a", type: "x", deps: ["ghost"] }],
    };
    const r = computeExecutionPlan(bad);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('unknown task "ghost"');
  });

  it("rejects duplicate task ids", () => {
    const bad: Dag = {
      tasks: [
        { id: "a", type: "x", deps: [] },
        { id: "a", type: "y", deps: [] },
      ],
    };
    const r = computeExecutionPlan(bad);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("duplicate task id");
  });

  it("rejects self-dependency", () => {
    const bad: Dag = {
      tasks: [{ id: "a", type: "x", deps: ["a"] }],
    };
    const r = computeExecutionPlan(bad);
    expect(r.ok).toBe(false);
  });
});

describe("dag-runner.runDag", () => {
  it("runs all tasks with the built-in pure runner", async () => {
    const r = await runDag(DIAMOND);
    expect(r.ok).toBe(true);
    expect(r.results.size).toBe(4);
    expect(r.executedWaves).toHaveLength(3);
    for (const v of r.results.values()) {
      expect(v.ok).toBe(true);
    }
  });

  it("fails unsupported task types without a supplied runner", async () => {
    const r = await runDag({ tasks: [{ id: "a", type: "external", deps: [] }] });
    expect(r.ok).toBe(false);
    expect(r.results.get("a")?.error).toContain("unsupported task type");
  });

  it("schedules independent tasks in parallel", async () => {
    // Per-task delay bumped to 100ms (was 50ms) so the parallel-vs-serial
    // gap is wider and resilient to macos-latest CI variance. Empirical:
    // 50ms+180ms tripped at 181ms (1ms over → flake on PR #10 CI).
    // Widen to:
    //   parallel:   3 sequential waves × 100ms = 300ms
    //   serialised: 4 tasks × 100ms = 400ms
    // 350ms threshold still catches serialization (≥400ms) with 50ms
    // of CI scheduler jitter headroom (4× the prior tolerance).
    const startTimes = new Map<string, number>();
    const runner: TaskRunner = async (input) => {
      startTimes.set(input.task.id, Date.now());
      await new Promise((r) => setTimeout(r, 100));
      return { ok: true, output: input.task.id };
    };
    const t0 = Date.now();
    const r = await runDag(DIAMOND, { runner });
    const t1 = Date.now();
    expect(r.ok).toBe(true);
    expect(t1 - t0).toBeLessThan(350);
    // left and right should start within a small window — bumped 15→40ms
    // for the same reason (CI scheduler jitter).
    const leftStart = startTimes.get("left");
    const rightStart = startTimes.get("right");
    if (leftStart === undefined || rightStart === undefined) throw new Error("missing start");
    expect(Math.abs(leftStart - rightStart)).toBeLessThan(40);
  });

  it("aborts downstream waves on failure (default)", async () => {
    const runner: TaskRunner = async (input) => {
      if (input.task.id === "left") return { ok: false, output: null, error: "broke" };
      return { ok: true, output: input.task.id };
    };
    const r = await runDag(DIAMOND, { runner });
    expect(r.ok).toBe(false);
    // Wave 0 + Wave 1 ran; Wave 2 (join) was aborted.
    expect(r.executedWaves).toHaveLength(2);
    expect(r.results.has("join")).toBe(false);
  });

  it("continues on failure when stopOnFirstFailure=false", async () => {
    const runner: TaskRunner = async (input) => {
      if (input.task.id === "left") return { ok: false, output: null, error: "broke" };
      return { ok: true, output: input.task.id };
    };
    const r = await runDag(DIAMOND, { runner, stopOnFirstFailure: false });
    expect(r.ok).toBe(false);
    expect(r.executedWaves).toHaveLength(3);
    // join still ran, even though `left` failed.
    expect(r.results.has("join")).toBe(true);
  });

  it("plan errors surface as run errors", async () => {
    const cyclic: Dag = {
      tasks: [
        { id: "a", type: "x", deps: ["b"] },
        { id: "b", type: "x", deps: ["a"] },
      ],
    };
    const r = await runDag(cyclic);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("cycle detected");
    expect(r.results.size).toBe(0);
  });

  it("survives runner throwing — converts to ok=false output", async () => {
    const runner: TaskRunner = async () => {
      throw new Error("runner crashed");
    };
    const r = await runDag(LINEAR, { runner });
    expect(r.ok).toBe(false);
    const a = r.results.get("a");
    if (!a) throw new Error("expected result a");
    expect(a.ok).toBe(false);
    expect(a.error).toContain("runner crashed");
  });
});

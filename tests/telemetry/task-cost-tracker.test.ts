/**
 * Tests for the per-task cost tracker.
 *
 * Coverage matrix:
 *   - Lifecycle: startTask → recordTurn → checkCap → setCap → endTask.
 *   - Validation: rejects negative / non-finite / unknown task id.
 *   - Cap semantics: unlimited path, within-cap, exceeded-by math,
 *     mid-task cap raise.
 *   - Immutability: snapshots are frozen, getters never expose the
 *     internal mutable record.
 *   - Formatter: with-cap and unlimited paths.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  TaskCostTracker,
  formatTaskCostReadout,
  type TaskCostSnapshot,
} from "../../src/telemetry/task-cost-tracker.js";

describe("TaskCostTracker.startTask", () => {
  let tracker: TaskCostTracker;
  beforeEach(() => {
    tracker = new TaskCostTracker();
  });

  it("starts a task with default unlimited cap", () => {
    const r = tracker.startTask("task-1", { now: 1000 });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.snapshot.taskId).toBe("task-1");
    expect(r.snapshot.label).toBe("task-1"); // defaults to taskId
    expect(r.snapshot.capUsd).toBeNull();
    expect(r.snapshot.totalUsd).toBe(0);
    expect(r.snapshot.startedAt).toBe(1000);
  });

  it("starts a task with explicit cap + label", () => {
    const r = tracker.startTask("task-2", { capUsd: 1.5, label: "deploy preview" });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.snapshot.capUsd).toBe(1.5);
    expect(r.snapshot.label).toBe("deploy preview");
  });

  it("rejects empty task id", () => {
    const r = tracker.startTask("");
    expect(r.ok).toBe(false);
  });

  it("rejects negative cap", () => {
    const r = tracker.startTask("task-x", { capUsd: -1 });
    expect(r.ok).toBe(false);
  });

  it("rejects non-finite cap", () => {
    const r = tracker.startTask("task-x", { capUsd: Number.POSITIVE_INFINITY });
    expect(r.ok).toBe(false);
  });

  it("snapshots are frozen", () => {
    const r = tracker.startTask("task-3");
    if (!r.ok) throw new Error("unreachable");
    expect(Object.isFrozen(r.snapshot)).toBe(true);
  });
});

describe("TaskCostTracker.recordTurn", () => {
  let tracker: TaskCostTracker;
  beforeEach(() => {
    tracker = new TaskCostTracker();
    tracker.startTask("t", { now: 1000 });
  });

  it("accumulates usd, tokens, and turn count", () => {
    tracker.recordTurn("t", { costUsd: 0.01, inputTokens: 100, outputTokens: 50, now: 2000 });
    tracker.recordTurn("t", { costUsd: 0.02, inputTokens: 200, outputTokens: 100, now: 3000 });
    const r = tracker.getTask("t");
    if (!r.ok) throw new Error("unreachable");
    expect(r.snapshot.totalUsd).toBeCloseTo(0.03, 5);
    expect(r.snapshot.inputTokens).toBe(300);
    expect(r.snapshot.outputTokens).toBe(150);
    expect(r.snapshot.turns).toBe(2);
    expect(r.snapshot.lastTurnAt).toBe(3000);
  });

  it("rejects unknown task id", () => {
    const r = tracker.recordTurn("missing", { costUsd: 0.01, inputTokens: 1, outputTokens: 1 });
    expect(r.ok).toBe(false);
  });

  it("rejects negative cost", () => {
    const r = tracker.recordTurn("t", { costUsd: -0.01, inputTokens: 1, outputTokens: 1 });
    expect(r.ok).toBe(false);
  });

  it("rejects NaN tokens", () => {
    const r = tracker.recordTurn("t", { costUsd: 0.01, inputTokens: NaN, outputTokens: 1 });
    expect(r.ok).toBe(false);
  });
});

describe("TaskCostTracker.checkCap", () => {
  let tracker: TaskCostTracker;
  beforeEach(() => {
    tracker = new TaskCostTracker();
  });

  it("returns ok with remaining=null when cap is unlimited", () => {
    tracker.startTask("u");
    const r = tracker.checkCap("u");
    expect(r.ok).toBe(true);
    expect(r.remainingUsd).toBeNull();
    expect(r.exceededBy).toBe(0);
  });

  it("returns ok with correct remaining within cap", () => {
    tracker.startTask("c", { capUsd: 1.0 });
    tracker.recordTurn("c", { costUsd: 0.3, inputTokens: 100, outputTokens: 50 });
    const r = tracker.checkCap("c");
    expect(r.ok).toBe(true);
    expect(r.remainingUsd).toBeCloseTo(0.7, 5);
  });

  it("returns NOT ok with exceededBy math when over cap", () => {
    tracker.startTask("over", { capUsd: 1.0 });
    tracker.recordTurn("over", { costUsd: 1.25, inputTokens: 100, outputTokens: 50 });
    const r = tracker.checkCap("over");
    expect(r.ok).toBe(false);
    expect(r.exceededBy).toBeCloseTo(0.25, 5);
    expect(r.reason).toMatch(/exceeded/);
  });

  it("returns NOT ok with structured reason for unknown task", () => {
    const r = tracker.checkCap("missing");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/unknown task/);
  });
});

describe("TaskCostTracker.setCap", () => {
  let tracker: TaskCostTracker;
  beforeEach(() => {
    tracker = new TaskCostTracker();
    tracker.startTask("s", { capUsd: 1.0 });
    tracker.recordTurn("s", { costUsd: 1.25, inputTokens: 100, outputTokens: 50 });
  });

  it("raises the cap mid-task so a previously-exceeded task is now ok", () => {
    const before = tracker.checkCap("s");
    expect(before.ok).toBe(false);
    tracker.setCap("s", 2.0);
    const after = tracker.checkCap("s");
    expect(after.ok).toBe(true);
    expect(after.remainingUsd).toBeCloseTo(0.75, 5);
  });

  it("supports converting to unlimited via null cap", () => {
    tracker.setCap("s", null);
    const r = tracker.checkCap("s");
    expect(r.ok).toBe(true);
    expect(r.remainingUsd).toBeNull();
  });

  it("rejects negative new cap", () => {
    const r = tracker.setCap("s", -1);
    expect(r.ok).toBe(false);
  });

  it("rejects setCap on unknown task", () => {
    const r = tracker.setCap("missing", 1);
    expect(r.ok).toBe(false);
  });
});

describe("TaskCostTracker.endTask + listTasks", () => {
  let tracker: TaskCostTracker;
  beforeEach(() => {
    tracker = new TaskCostTracker();
  });

  it("returns final snapshot then removes the task", () => {
    tracker.startTask("e");
    tracker.recordTurn("e", { costUsd: 0.05, inputTokens: 100, outputTokens: 50 });
    const r = tracker.endTask("e");
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.snapshot.totalUsd).toBeCloseTo(0.05, 5);
    // After end, lookup fails
    const after = tracker.getTask("e");
    expect(after.ok).toBe(false);
  });

  it("listTasks reflects every live task and is frozen", () => {
    tracker.startTask("a");
    tracker.startTask("b");
    tracker.startTask("c");
    const list = tracker.listTasks();
    expect(list).toHaveLength(3);
    expect(Object.isFrozen(list)).toBe(true);
  });
});

describe("formatTaskCostReadout", () => {
  function snap(over: Partial<TaskCostSnapshot> = {}): TaskCostSnapshot {
    return {
      taskId: "t",
      label: over.label ?? "test-task",
      totalUsd: over.totalUsd ?? 0.025,
      capUsd: over.capUsd ?? null,
      inputTokens: over.inputTokens ?? 12500,
      outputTokens: over.outputTokens ?? 4200,
      turns: over.turns ?? 3,
      startedAt: 1000,
      lastTurnAt: 2000,
    };
  }

  it("renders unlimited cap as '$cost · turns · tokens'", () => {
    const out = formatTaskCostReadout(snap());
    expect(out).toBe("test-task · $0.025 · 3 turns · 12.5K in / 4.2K out");
  });

  it("renders with-cap form as '$cost / $cap'", () => {
    const out = formatTaskCostReadout(snap({ capUsd: 1.0 }));
    expect(out).toBe("test-task · $0.025 / $1.00 · 3 turns · 12.5K in / 4.2K out");
  });

  it("handles single-turn pluralisation correctly", () => {
    const out = formatTaskCostReadout(snap({ turns: 1 }));
    expect(out).toMatch(/1 turn /);
  });

  it("handles million-token scale", () => {
    const out = formatTaskCostReadout(snap({ inputTokens: 2_500_000 }));
    expect(out).toMatch(/2\.5M in/);
  });
});

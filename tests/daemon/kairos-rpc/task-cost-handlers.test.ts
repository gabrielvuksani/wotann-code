/**
 * task.cost.* RPC handler tests.
 *
 * Exercises the cross-surface wire: TUI / macOS / iOS clients all call
 * the same 7 handlers (`task.cost.{start,record,get,list,check_cap,
 * set_cap,end}`) through the JSON-RPC envelope. These tests prove the
 * dispatcher parses params correctly and round-trips the TaskCostTracker
 * snapshot back to the caller without drift.
 *
 * No daemon socket spin-up; the handler is exercised in-process by
 * direct map lookup, mirroring the kairos-rpc-safe-step.test.ts pattern.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { KairosRPCHandler } from "../../../src/daemon/kairos-rpc.js";

type AsyncRpcResult = Record<string, unknown>;

/**
 * Call a handler the way the daemon's dispatcher would — pulls the
 * named entry off the handlers map (private; cast through unknown to
 * keep the test free of dependency on @ts-internal exposures the
 * production code doesn't carry).
 */
async function call(
  handler: KairosRPCHandler,
  method: string,
  params: Record<string, unknown>,
): Promise<AsyncRpcResult> {
  const handlers = (handler as unknown as {
    handlers: Map<string, (p: Record<string, unknown>) => Promise<AsyncRpcResult>>;
  }).handlers;
  const fn = handlers.get(method);
  if (!fn) throw new Error(`no handler: ${method}`);
  return fn(params);
}

describe("task.cost.start", () => {
  let h: KairosRPCHandler;
  beforeEach(() => {
    h = new KairosRPCHandler();
  });

  it("starts a task with default unlimited cap", async () => {
    const r = await call(h, "task.cost.start", { taskId: "t1" });
    expect(r["ok"]).toBe(true);
    const snap = r["snapshot"] as { taskId: string; capUsd: number | null };
    expect(snap.taskId).toBe("t1");
    expect(snap.capUsd).toBeNull();
  });

  it("starts a task with explicit cap + label", async () => {
    const r = await call(h, "task.cost.start", {
      taskId: "t2",
      capUsd: 2.5,
      label: "deploy",
    });
    expect(r["ok"]).toBe(true);
    const snap = r["snapshot"] as { capUsd: number; label: string };
    expect(snap.capUsd).toBe(2.5);
    expect(snap.label).toBe("deploy");
  });

  it("rejects missing taskId with a structured error", async () => {
    const r = await call(h, "task.cost.start", {});
    expect(r["ok"]).toBe(false);
    expect(r["error"]).toMatch(/taskId required/);
  });
});

describe("task.cost.record + get", () => {
  let h: KairosRPCHandler;
  beforeEach(async () => {
    h = new KairosRPCHandler();
    await call(h, "task.cost.start", { taskId: "t" });
  });

  it("accumulates usd + tokens + turn count across calls", async () => {
    await call(h, "task.cost.record", {
      taskId: "t",
      costUsd: 0.01,
      inputTokens: 100,
      outputTokens: 50,
    });
    await call(h, "task.cost.record", {
      taskId: "t",
      costUsd: 0.02,
      inputTokens: 200,
      outputTokens: 100,
    });
    const r = await call(h, "task.cost.get", { taskId: "t" });
    expect(r["ok"]).toBe(true);
    const snap = r["snapshot"] as {
      totalUsd: number;
      inputTokens: number;
      outputTokens: number;
      turns: number;
    };
    expect(snap.totalUsd).toBeCloseTo(0.03, 5);
    expect(snap.inputTokens).toBe(300);
    expect(snap.outputTokens).toBe(150);
    expect(snap.turns).toBe(2);
  });

  it("returns structured failure for an unknown task on get", async () => {
    const r = await call(h, "task.cost.get", { taskId: "missing" });
    expect(r["ok"]).toBe(false);
    // Tracker returns `reason` for module-level failures; the handler
    // surfaces that verbatim. Tests against an unknown-task probe both
    // possible fields so a future tracker tweak to "error" doesn't
    // silently regress this assertion.
    const msg = String((r["reason"] ?? r["error"]) ?? "");
    expect(msg).toMatch(/unknown task/);
  });

  it("rejects negative cost values on record (structured)", async () => {
    const r = await call(h, "task.cost.record", {
      taskId: "t",
      costUsd: -0.01,
      inputTokens: 100,
      outputTokens: 50,
    });
    expect(r["ok"]).toBe(false);
  });
});

describe("task.cost.list + check_cap + set_cap", () => {
  let h: KairosRPCHandler;
  beforeEach(async () => {
    h = new KairosRPCHandler();
    await call(h, "task.cost.start", { taskId: "a" });
    await call(h, "task.cost.start", { taskId: "b", capUsd: 1.0 });
  });

  it("list returns every live task", async () => {
    const r = await call(h, "task.cost.list", {});
    expect(r["ok"]).toBe(true);
    const tasks = r["tasks"] as Array<{ taskId: string }>;
    expect(tasks.map((t) => t.taskId).sort()).toEqual(["a", "b"]);
  });

  it("check_cap: ok with remainingUsd:null for unlimited", async () => {
    const r = await call(h, "task.cost.check_cap", { taskId: "a" });
    expect(r["ok"]).toBe(true);
    expect(r["remainingUsd"]).toBeNull();
  });

  it("check_cap: NOT ok with exceededBy math when over cap", async () => {
    await call(h, "task.cost.record", {
      taskId: "b",
      costUsd: 1.5,
      inputTokens: 1,
      outputTokens: 1,
    });
    const r = await call(h, "task.cost.check_cap", { taskId: "b" });
    expect(r["ok"]).toBe(false);
    expect(r["exceededBy"]).toBeCloseTo(0.5, 5);
  });

  it("set_cap raises an exceeded task back into ok territory", async () => {
    await call(h, "task.cost.record", {
      taskId: "b",
      costUsd: 1.5,
      inputTokens: 1,
      outputTokens: 1,
    });
    const before = await call(h, "task.cost.check_cap", { taskId: "b" });
    expect(before["ok"]).toBe(false);

    await call(h, "task.cost.set_cap", { taskId: "b", capUsd: 3.0 });
    const after = await call(h, "task.cost.check_cap", { taskId: "b" });
    expect(after["ok"]).toBe(true);
    expect(after["remainingUsd"]).toBeCloseTo(1.5, 5);
  });

  it("set_cap accepts null to convert to unlimited", async () => {
    await call(h, "task.cost.set_cap", { taskId: "b", capUsd: null });
    const r = await call(h, "task.cost.check_cap", { taskId: "b" });
    expect(r["ok"]).toBe(true);
    expect(r["remainingUsd"]).toBeNull();
  });
});

describe("task.cost.end", () => {
  it("removes the task and subsequent get returns unknown-task error", async () => {
    const h = new KairosRPCHandler();
    await call(h, "task.cost.start", { taskId: "x" });
    const ended = await call(h, "task.cost.end", { taskId: "x" });
    expect(ended["ok"]).toBe(true);
    const after = await call(h, "task.cost.get", { taskId: "x" });
    expect(after["ok"]).toBe(false);
  });

  it("end on unknown task surfaces structured failure (does not throw)", async () => {
    const h = new KairosRPCHandler();
    const r = await call(h, "task.cost.end", { taskId: "missing" });
    expect(r["ok"]).toBe(false);
    const msg = String((r["reason"] ?? r["error"]) ?? "");
    expect(msg).toMatch(/unknown task/);
  });
});

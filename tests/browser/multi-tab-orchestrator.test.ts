/**
 * Tests for src/browser/multi-tab-orchestrator.ts.
 *
 * Verifies state-machine + dispatch:
 *   - immutable session ops (open, enqueue, cancel)
 *   - dispatchOne respects maxParallel
 *   - successful task → succeeded once queue drains
 *   - failed task → failed terminal state
 *   - driver throw → captured as failed
 *   - summarizeState aggregates correctly
 */
import { describe, expect, it, vi } from "vitest";
import {
  cancelSession,
  createMultiTabState,
  dispatchOne,
  enqueueTask,
  openSession,
  summarizeState,
  type TabDriver,
  type TabSession,
  type TabTask,
} from "../../src/browser/multi-tab-orchestrator.js";

const task = (id: string): TabTask => ({ id, description: `desc-${id}`, createdAt: 0 });

describe("multi-tab-orchestrator", () => {
  it("createMultiTabState clamps non-positive maxParallel to 1", () => {
    expect(createMultiTabState(0).maxParallel).toBe(1);
    expect(createMultiTabState(-5).maxParallel).toBe(1);
    expect(createMultiTabState(4).maxParallel).toBe(4);
  });

  it("openSession is idempotent for same id", () => {
    let s = createMultiTabState(2);
    s = openSession(s, "tab-1");
    s = openSession(s, "tab-1");
    expect(s.sessions).toHaveLength(1);
  });

  it("enqueueTask + cancelSession produce new immutable state", () => {
    let s = createMultiTabState(2);
    s = openSession(s, "tab-1");
    s = enqueueTask(s, "tab-1", task("t1"));
    expect(s.sessions[0]?.queue).toHaveLength(1);
    s = cancelSession(s, "tab-1");
    expect(s.sessions[0]?.state).toBe("cancelled");
  });

  it("dispatchOne respects maxParallel cap", async () => {
    let s = createMultiTabState(1);
    s = openSession(s, "tab-1");
    s = openSession(s, "tab-2");
    s = enqueueTask(s, "tab-1", task("a"));
    s = enqueueTask(s, "tab-2", task("b"));

    const driver: TabDriver = {
      runTask: vi.fn(async (_session: TabSession, _t: TabTask) => ({
        state: "succeeded" as const,
        note: "ok",
      })),
    };

    const r = await dispatchOne(s, { driver });
    expect(r.dispatched).toHaveLength(1);
  });

  it("dispatches all sessions when maxParallel ≥ count", async () => {
    let s = createMultiTabState(4);
    for (const id of ["a", "b", "c"]) {
      s = openSession(s, id);
      s = enqueueTask(s, id, task(`task-${id}`));
    }
    const driver: TabDriver = {
      runTask: vi.fn(async (_sess: TabSession, _t: TabTask) => ({
        state: "succeeded" as const,
        note: "ok",
      })),
    };
    const r = await dispatchOne(s, { driver });
    expect(r.dispatched).toHaveLength(3);
    expect(r.nextState.sessions.every((sess) => sess.state === "succeeded")).toBe(true);
  });

  it("driver-returned 'failed' state moves session to failed", async () => {
    let s = createMultiTabState(2);
    s = openSession(s, "tab-x");
    s = enqueueTask(s, "tab-x", task("t1"));
    const driver: TabDriver = {
      runTask: vi.fn(async () => ({ state: "failed" as const, note: "boom" })),
    };
    const r = await dispatchOne(s, { driver });
    expect(r.nextState.sessions[0]?.state).toBe("failed");
    expect(r.nextState.sessions[0]?.history[0]?.note).toBe("boom");
  });

  it("driver throw is folded into history as failed", async () => {
    let s = createMultiTabState(2);
    s = openSession(s, "tab-x");
    s = enqueueTask(s, "tab-x", task("t1"));
    const driver: TabDriver = {
      runTask: vi.fn(async () => {
        throw new Error("driver-broke");
      }),
    };
    const r = await dispatchOne(s, { driver });
    expect(r.nextState.sessions[0]?.state).toBe("failed");
    expect(r.nextState.sessions[0]?.history[0]?.note).toContain("driver-broke");
  });

  it("session with multiple tasks remains pending until queue drains", async () => {
    let s = createMultiTabState(2);
    s = openSession(s, "tab-x");
    s = enqueueTask(s, "tab-x", task("t1"));
    s = enqueueTask(s, "tab-x", task("t2"));
    const driver: TabDriver = {
      runTask: vi.fn(async () => ({ state: "succeeded" as const, note: "ok" })),
    };
    const r1 = await dispatchOne(s, { driver });
    expect(r1.nextState.sessions[0]?.state).toBe("pending");
    const r2 = await dispatchOne(r1.nextState, { driver });
    expect(r2.nextState.sessions[0]?.state).toBe("succeeded");
  });

  it("summarizeState returns totals across all states", async () => {
    let s = createMultiTabState(2);
    s = openSession(s, "a");
    s = enqueueTask(s, "a", task("t1"));
    s = openSession(s, "b");
    s = enqueueTask(s, "b", task("t1"));
    s = cancelSession(s, "b");
    const counts = summarizeState(s);
    expect(counts.pending).toBe(1);
    expect(counts.cancelled).toBe(1);
  });

  it("dispatchOne returns the same state when nothing pending", async () => {
    const s = createMultiTabState(2);
    const driver: TabDriver = {
      runTask: vi.fn(async () => ({ state: "succeeded" as const, note: "ok" })),
    };
    const r = await dispatchOne(s, { driver });
    expect(r.dispatched).toHaveLength(0);
    expect(r.nextState).toBe(s);
  });
});

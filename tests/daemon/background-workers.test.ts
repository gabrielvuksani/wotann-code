/**
 * Tests for src/daemon/background-workers.ts.
 *
 * Coverage strategy:
 *   - Constructor: workers map populated; enabled defaults respect static config
 *   - getWorkersForSchedule: returns sorted by priority, filtered by schedule
 *   - toHeartbeatTasks: maps to {name, schedule, enabled}
 *   - executeWorker: returns success=false for unknown worker
 *   - executeWorker: returns 'skipped' message when runtime not set
 *   - executeWorker: failed handlers caught (no throw)
 *   - getStatus: returns array of {id,name,enabled,lastRun,lastResult}
 *   - setEnabled: flips a worker's enabled flag
 *   - getAllWorkers: returns frozen-ish copy of config
 *
 * NOTE: the dispatchWorker handlers all need a real WotannRuntime; without
 * one they short-circuit on the `if (!this.runtime)` guard and return a
 * "skipped" message. We rely on that path to exercise behavior without
 * instantiating the full runtime.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { BackgroundWorkerManager } from "../../src/daemon/background-workers.js";

describe("BackgroundWorkerManager - basics", () => {
  let mgr: BackgroundWorkerManager;

  beforeEach(() => {
    mgr = new BackgroundWorkerManager();
  });

  it("getAllWorkers returns the full worker list", () => {
    const all = mgr.getAllWorkers();
    expect(all.length).toBeGreaterThanOrEqual(12);
    expect(all.some((w) => w.id === "ultralearn")).toBe(true);
  });

  it("getWorkersForSchedule returns enabled workers for the schedule", () => {
    const onWake = mgr.getWorkersForSchedule("on-wake");
    expect(onWake.every((w) => w.schedule === "on-wake")).toBe(true);
    expect(onWake.every((w) => w.enabled)).toBe(true);

    const nightly = mgr.getWorkersForSchedule("nightly");
    expect(nightly.every((w) => w.schedule === "nightly")).toBe(true);
  });

  it("getWorkersForSchedule returns sorted by priority (ascending)", () => {
    const periodic = mgr.getWorkersForSchedule("periodic");
    for (let i = 1; i < periodic.length; i++) {
      expect(periodic[i]!.priority).toBeGreaterThanOrEqual(periodic[i - 1]!.priority);
    }
  });

  it("toHeartbeatTasks returns {name, schedule, enabled} for each worker", () => {
    const tasks = mgr.toHeartbeatTasks();
    expect(tasks.length).toBe(mgr.getAllWorkers().length);
    for (const t of tasks) {
      expect(typeof t.name).toBe("string");
      expect(["on-wake", "periodic", "nightly"]).toContain(t.schedule);
      expect(typeof t.enabled).toBe("boolean");
    }
  });
});

describe("BackgroundWorkerManager - executeWorker", () => {
  let mgr: BackgroundWorkerManager;

  beforeEach(() => {
    mgr = new BackgroundWorkerManager();
  });

  it("returns success=false for unknown worker id", async () => {
    const res = await mgr.executeWorker("never-existed");
    expect(res.success).toBe(false);
    expect(res.message).toContain("not found or disabled");
  });

  it("returns success=false for disabled worker", async () => {
    // 'document' is disabled by default
    const res = await mgr.executeWorker("document");
    expect(res.success).toBe(false);
  });

  it("returns 'skipped' message when runtime is not set (default-enabled worker)", async () => {
    const res = await mgr.executeWorker("predict");
    expect(res.success).toBe(true);
    expect(res.message).toContain("skipped");
    expect(res.message).toContain("no runtime");
  });

  it("preload handler returns 'skipped' without runtime", async () => {
    const res = await mgr.executeWorker("preload");
    expect(res.success).toBe(true);
    expect(res.message).toContain("skipped");
  });
});

describe("BackgroundWorkerManager - setEnabled", () => {
  let mgr: BackgroundWorkerManager;

  beforeEach(() => {
    mgr = new BackgroundWorkerManager();
  });

  it("flips a worker's enabled flag", () => {
    expect(mgr.setEnabled("document", true)).toBe(true);
    const workers = mgr.getAllWorkers();
    const doc = workers.find((w) => w.id === "document");
    expect(doc?.enabled).toBe(true);

    mgr.setEnabled("document", false);
    const workers2 = mgr.getAllWorkers();
    const doc2 = workers2.find((w) => w.id === "document");
    expect(doc2?.enabled).toBe(false);
  });

  it("returns false for unknown worker id", () => {
    expect(mgr.setEnabled("never-existed", true)).toBe(false);
  });
});

describe("BackgroundWorkerManager - getStatus", () => {
  let mgr: BackgroundWorkerManager;

  beforeEach(() => {
    mgr = new BackgroundWorkerManager();
  });

  it("returns array of {id,name,enabled,lastRun,lastResult} per worker", () => {
    const status = mgr.getStatus();
    expect(status.length).toBe(mgr.getAllWorkers().length);
    for (const s of status) {
      expect(typeof s.id).toBe("string");
      expect(typeof s.name).toBe("string");
      expect(typeof s.enabled).toBe("boolean");
      // lastRun + lastResult are null before any executions
      expect(s.lastRun).toBeNull();
      expect(s.lastResult).toBeNull();
    }
  });

  it("records lastRun + lastResult after a successful executeWorker call", async () => {
    await mgr.executeWorker("predict");
    const status = mgr.getStatus();
    const predict = status.find((s) => s.id === "predict");
    // The dispatchWorker returns the "skipped (no runtime)" message,
    // which is a successful return — so both lastRun + lastResult are
    // set after the call.
    expect(predict?.lastRun).toBeGreaterThan(0);
    expect(predict?.lastResult).toContain("skipped");
  });
});

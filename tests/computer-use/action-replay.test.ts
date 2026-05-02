/**
 * Tests for src/computer-use/action-replay.ts.
 *
 * Verifies record-replay session shape:
 *   - startRecording / appendStep produce immutable sessions
 *   - serialize/deserialize round-trip
 *   - replay calls the executor in order
 *   - sensitive steps prompt confirm; declined → skipped
 *   - executor errors are folded into ReplayStepResult, not thrown
 */
import { describe, expect, it, vi } from "vitest";
import type { AtomicAction } from "../../src/computer-use/action-repertoire.js";
import {
  appendStep,
  deserializeSession,
  replaySession,
  serializeSession,
  startRecording,
} from "../../src/computer-use/action-replay.js";

const noteAction: AtomicAction = { type: "screenshot" };
const clickAction: AtomicAction = { type: "click", at: { x: 1, y: 2 } };

describe("action-replay", () => {
  it("starts a recording with empty steps and a fixed timestamp", () => {
    const s = startRecording("rec-1", () => 1000);
    expect(s.id).toBe("rec-1");
    expect(s.startedAt).toBe(1000);
    expect(s.steps).toHaveLength(0);
  });

  it("appendStep produces a new session, never mutates", () => {
    const s0 = startRecording("rec-1", () => 1000);
    const s1 = appendStep(s0, noteAction, "ok", { note: "first" }, () => 1100);
    expect(s0.steps).toHaveLength(0);
    expect(s1.steps).toHaveLength(1);
    expect(s1.steps[0]?.note).toBe("first");
    expect(s1.steps[0]?.outcome).toBe("ok");
    expect(s1.steps[0]?.timestamp).toBe(1100);
  });

  it("serialize then deserialize round-trips a session", () => {
    let s = startRecording("rec-2", () => 2000);
    s = appendStep(s, clickAction, "ok", {}, () => 2100);
    const raw = serializeSession(s);
    const restored = deserializeSession(raw);
    expect(restored).not.toBeNull();
    expect(restored?.id).toBe("rec-2");
    expect(restored?.steps).toHaveLength(1);
  });

  it("deserialize returns null on malformed JSON", () => {
    expect(deserializeSession("not-json")).toBeNull();
    expect(deserializeSession("{}")).toBeNull();
  });

  it("replay calls the executor in order and reports ok results", async () => {
    let s = startRecording("rec-3", () => 3000);
    s = appendStep(s, noteAction, "ok", {}, () => 3001);
    s = appendStep(s, clickAction, "ok", {}, () => 3002);

    const calls: string[] = [];
    const executor = {
      execute: vi.fn(async (a: AtomicAction) => {
        calls.push(a.type);
        return { outcome: "ok" };
      }),
    };

    const report = await replaySession(s, { executor });
    expect(report.results).toHaveLength(2);
    expect(report.results[0]?.status).toBe("ok");
    expect(report.results[1]?.status).toBe("ok");
    expect(calls).toEqual(["screenshot", "click"]);
    expect(report.stoppedEarly).toBe(false);
  });

  it("sensitive steps prompt confirm; declined → skipped & stops", async () => {
    let s = startRecording("rec-4", () => 4000);
    s = appendStep(s, clickAction, "ok", {}, () => 4001);
    s = appendStep(s, noteAction, "ok", {}, () => 4002);

    const executor = { execute: vi.fn(async () => ({ outcome: "ok" })) };
    const confirm = vi.fn(async () => false);
    const needsConfirm = (a: AtomicAction): boolean => a.type === "click";

    const report = await replaySession(s, { executor, needsConfirm, confirm });
    expect(report.stoppedEarly).toBe(true);
    expect(report.results[0]?.status).toBe("skipped");
    // executor never ran because we stopped on the first skipped sensitive step
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it("executor errors fold into ReplayStepResult", async () => {
    let s = startRecording("rec-5", () => 5000);
    s = appendStep(s, clickAction, "ok", {}, () => 5001);
    const executor = { execute: vi.fn(async () => ({ outcome: "", error: "click-failed" })) };
    const report = await replaySession(s, { executor });
    expect(report.results[0]?.status).toBe("error");
    expect(report.results[0]?.detail).toBe("click-failed");
    expect(report.stoppedEarly).toBe(true);
  });

  it("executor throws fold into ReplayStepResult", async () => {
    let s = startRecording("rec-6", () => 6000);
    s = appendStep(s, clickAction, "ok", {}, () => 6001);
    const executor = {
      execute: vi.fn(async () => {
        throw new Error("boom");
      }),
    };
    const report = await replaySession(s, { executor });
    expect(report.results[0]?.status).toBe("error");
    expect(report.results[0]?.detail).toBe("boom");
  });

  it("aborted when sensitive but no confirm fn provided", async () => {
    let s = startRecording("rec-7", () => 7000);
    s = appendStep(s, clickAction, "ok", {}, () => 7001);
    const executor = { execute: vi.fn(async () => ({ outcome: "ok" })) };
    const report = await replaySession(s, { executor, confirmEvery: true });
    expect(report.results[0]?.status).toBe("aborted");
  });
});

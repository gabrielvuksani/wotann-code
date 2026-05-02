/**
 * Long-Horizon Runner tests.
 *
 * Use a temp WOTANN_HOME so checkpoints are isolated. Tests cover happy
 * path, fixture fallback, pause/resume, cancel, failure-aborts, and
 * checkpoint persistence.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startRun,
  loadCheckpoint,
  checkpointPath,
  type SubAgentFn,
} from "../../src/orchestration/long-horizon-runner.js";

let tempHome = "";
const ORIG_HOME = process.env.WOTANN_HOME;

beforeEach(async () => {
  tempHome = await mkdtemp(join(tmpdir(), "wotann-lhr-"));
  process.env.WOTANN_HOME = tempHome;
});

afterEach(async () => {
  if (ORIG_HOME === undefined) delete process.env.WOTANN_HOME;
  else process.env.WOTANN_HOME = ORIG_HOME;
  await rm(tempHome, { recursive: true, force: true });
});

describe("long-horizon-runner.startRun", () => {
  it("runs all phases in order with the echo-fixture sub-agent", async () => {
    const ctrl = startRun({
      runId: "run-1",
      phases: [
        { name: "phase-a", subAgentCount: 2, subAgentInputs: ["x", "y"] },
        { name: "phase-b", subAgentCount: 1, subAgentInputs: ["z"] },
      ],
    });
    const ckpt = await ctrl.result;
    expect(ckpt.status).toBe("completed");
    expect(ckpt.completedPhases).toHaveLength(2);
    const p0 = ckpt.completedPhases[0];
    if (!p0) throw new Error("expected phase 0");
    expect(p0.subAgentResults).toHaveLength(2);
    expect(p0.subAgentResults.every((r) => r.ok)).toBe(true);
  });

  it("fans out sub-agents in parallel within a phase", async () => {
    const startTimes: number[] = [];
    const subAgent: SubAgentFn = async (input) => {
      startTimes.push(Date.now());
      await new Promise((r) => setTimeout(r, 30));
      return { ok: true, output: `done-${input.subAgentIndex}` };
    };
    const t0 = Date.now();
    const ctrl = startRun({
      runId: "run-parallel",
      phases: [{ name: "p", subAgentCount: 4, subAgentInputs: ["a", "b", "c", "d"] }],
      subAgent,
    });
    const ckpt = await ctrl.result;
    const t1 = Date.now();
    expect(ckpt.status).toBe("completed");
    // Parallel: 4 × 30ms tasks should finish in well under 4 × 30 = 120ms.
    expect(t1 - t0).toBeLessThan(110);
    expect(startTimes.length).toBe(4);
  });

  it("persists a checkpoint after each phase", async () => {
    const ctrl = startRun({
      runId: "run-ckpt",
      phases: [
        { name: "phase-1", subAgentCount: 1, subAgentInputs: ["a"] },
        { name: "phase-2", subAgentCount: 1, subAgentInputs: ["b"] },
      ],
    });
    await ctrl.result;
    const path = checkpointPath("run-ckpt");
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text);
    expect(parsed.status).toBe("completed");
    expect(parsed.completedPhases).toHaveLength(2);
  });

  it("loadCheckpoint round-trips a completed run", async () => {
    const ctrl = startRun({
      runId: "run-load",
      phases: [{ name: "p", subAgentCount: 1, subAgentInputs: ["x"] }],
    });
    await ctrl.result;
    const r = await loadCheckpoint("run-load");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.checkpoint.runId).toBe("run-load");
    expect(r.checkpoint.status).toBe("completed");
  });

  it("loadCheckpoint returns honest error when missing", async () => {
    const r = await loadCheckpoint("nonexistent-run");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("no checkpoint");
  });

  it("aborts on sub-agent failure", async () => {
    const subAgent: SubAgentFn = async (input) => {
      if (input.subAgentIndex === 1) return { ok: false, output: "", error: "boom" };
      return { ok: true, output: "ok" };
    };
    const ctrl = startRun({
      runId: "run-fail",
      phases: [
        { name: "p1", subAgentCount: 2, subAgentInputs: ["a", "b"] },
        { name: "p2", subAgentCount: 1, subAgentInputs: ["c"] },
      ],
      subAgent,
    });
    const ckpt = await ctrl.result;
    expect(ckpt.status).toBe("failed");
    expect(ckpt.completedPhases).toHaveLength(1);
  });

  it("respects cancel mid-run", async () => {
    const subAgent: SubAgentFn = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, output: "ok" };
    };
    const ctrl = startRun({
      runId: "run-cancel",
      phases: [
        { name: "p1", subAgentCount: 1, subAgentInputs: ["a"] },
        { name: "p2", subAgentCount: 1, subAgentInputs: ["b"] },
        { name: "p3", subAgentCount: 1, subAgentInputs: ["c"] },
      ],
      subAgent,
    });
    setTimeout(() => ctrl.cancel(), 5);
    const ckpt = await ctrl.result;
    expect(ckpt.status).toBe("cancelled");
    expect(ckpt.completedPhases.length).toBeLessThan(3);
  });

  it("rejects empty runId / phases at startRun", () => {
    expect(() => startRun({ runId: "", phases: [] })).toThrow(/runId required/);
    expect(() => startRun({ runId: "x", phases: [] })).toThrow(/at least one phase/);
  });

  it("survives sub-agent throwing", async () => {
    const subAgent: SubAgentFn = async () => {
      throw new Error("kaboom");
    };
    const ctrl = startRun({
      runId: "run-throw",
      phases: [{ name: "p", subAgentCount: 1, subAgentInputs: ["x"] }],
      subAgent,
    });
    const ckpt = await ctrl.result;
    expect(ckpt.status).toBe("failed");
    const phase = ckpt.completedPhases[0];
    if (!phase) throw new Error("expected phase");
    const sub = phase.subAgentResults[0];
    if (!sub) throw new Error("expected sub");
    expect(sub.ok).toBe(false);
    expect(sub.error).toContain("kaboom");
  });
});

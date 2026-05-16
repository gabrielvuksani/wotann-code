/**
 * Long-Horizon Runner wire test — proves the deer-flow-style parallel-fanout
 * orchestrator at `src/orchestration/long-horizon-runner.ts` is reachable
 * from the production AutonomousExecutor via the `longHorizon` config gate.
 *
 * Coverage:
 *   - Config gate: `runLongHorizon` throws when `longHorizon.enabled !== true`.
 *   - Config gate: `runLongHorizon` returns a real controller when enabled.
 *   - Echo fixture: AutonomousExecutor.buildEchoSubAgent matches the runner's
 *     internal fixture so callers without LLM wiring still produce
 *     deterministic phase outputs.
 *   - End-to-end: a 2-phase run through the executor's gate produces a
 *     completed checkpoint and persists it under
 *     `${WOTANN_HOME}/long-horizon-checkpoints/<runId>.json`.
 *   - Per-instance state (QB #7): two executors with different config don't
 *     share controllers; each `runLongHorizon` returns a fresh one.
 *   - Honest stub (QB #6): the gate throws fast when the flag is off — no
 *     silent degradation to a no-op.
 *
 * WOTANN_HOME is redirected to a temp dir so the test never touches the
 * real `~/.wotann/long-horizon-checkpoints/` tree.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { AutonomousExecutor } from "../../src/orchestration/autonomous.js";
import type {
  LongHorizonPhase,
  RunCheckpoint,
  SubAgentFn,
} from "../../src/orchestration/long-horizon-runner.js";

let tmpHome: string;
let originalWotannHome: string | undefined;

beforeEach(async () => {
  tmpHome = await mkdtemp(join(tmpdir(), "wotann-lhr-wire-"));
  originalWotannHome = process.env["WOTANN_HOME"];
  process.env["WOTANN_HOME"] = tmpHome;
});

afterEach(async () => {
  if (originalWotannHome === undefined) {
    delete process.env["WOTANN_HOME"];
  } else {
    process.env["WOTANN_HOME"] = originalWotannHome;
  }
  await rm(tmpHome, { recursive: true, force: true });
});

// ── Gate behavior ───────────────────────────────────────────────

describe("Long-Horizon wire — config gate", () => {
  it("throws fast when longHorizon config is unset (honest stub, QB #6)", () => {
    const exec = new AutonomousExecutor();
    expect(() =>
      exec.runLongHorizon({
        runId: "no-config",
        phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["x"] }],
      }),
    ).toThrow(/longHorizon.enabled/);
  });

  it("throws fast when longHorizon.enabled is false (no silent fallback)", () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: false } });
    expect(() =>
      exec.runLongHorizon({
        runId: "disabled",
        phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["x"] }],
      }),
    ).toThrow(/longHorizon.enabled/);
  });

  it("validates runId is non-empty when enabled", () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    expect(() =>
      exec.runLongHorizon({
        runId: "",
        phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["x"] }],
      }),
    ).toThrow(/non-empty runId/);
  });

  it("validates phases is non-empty when enabled", () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    expect(() =>
      exec.runLongHorizon({
        runId: "no-phases",
        phases: [],
      }),
    ).toThrow(/at least one phase/);
  });
});

// ── Controller behavior ─────────────────────────────────────────

describe("Long-Horizon wire — controller and runner integration", () => {
  it("returns a controller with the runId, status, and pause/cancel methods", () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const ctrl = exec.runLongHorizon({
      runId: "ctrl-shape",
      phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["x"] }],
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    expect(ctrl.runId).toBe("ctrl-shape");
    expect(typeof ctrl.pause).toBe("function");
    expect(typeof ctrl.resume).toBe("function");
    expect(typeof ctrl.cancel).toBe("function");
    expect(typeof ctrl.status).toBe("function");
    expect(["running", "completed"]).toContain(ctrl.status());
    return ctrl.result; // drain so the run completes before tmpHome cleanup
  });

  it("runs all phases with the echo fixture and reports completed status", async () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const phases: LongHorizonPhase[] = [
      { name: "outline", subAgentCount: 2, subAgentInputs: ["a", "b"] },
      { name: "draft", subAgentCount: 1, subAgentInputs: ["c"] },
    ];
    const ctrl = exec.runLongHorizon({
      runId: "end-to-end",
      phases,
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    const checkpoint: RunCheckpoint = await ctrl.result;
    expect(checkpoint.runId).toBe("end-to-end");
    expect(checkpoint.status).toBe("completed");
    expect(checkpoint.completedPhases).toHaveLength(2);
    // Phase 1: 2 sub-agents.
    expect(checkpoint.completedPhases[0]?.subAgentResults).toHaveLength(2);
    expect(checkpoint.completedPhases[0]?.subAgentResults[0]?.ok).toBe(true);
    // Phase 2: 1 sub-agent.
    expect(checkpoint.completedPhases[1]?.subAgentResults).toHaveLength(1);
    // The echo fixture embeds phase + idx + prompt in `output`.
    expect(checkpoint.completedPhases[0]?.subAgentResults[0]?.output).toContain("phase=outline");
    expect(checkpoint.completedPhases[1]?.subAgentResults[0]?.output).toContain("phase=draft");
  });

  it("persists a checkpoint under WOTANN_HOME/long-horizon-checkpoints/<runId>.json", async () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const ctrl = exec.runLongHorizon({
      runId: "persist-test",
      phases: [{ name: "only", subAgentCount: 1, subAgentInputs: ["solo"] }],
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    await ctrl.result;
    const path = join(tmpHome, "long-horizon-checkpoints", "persist-test.json");
    expect(existsSync(path)).toBe(true);
    const text = await readFile(path, "utf8");
    const ckpt = JSON.parse(text) as RunCheckpoint;
    expect(ckpt.runId).toBe("persist-test");
    expect(ckpt.status).toBe("completed");
    expect(ckpt.completedPhases).toHaveLength(1);
  });

  it("loadLongHorizonCheckpoint reads the persisted file back", async () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const ctrl = exec.runLongHorizon({
      runId: "load-roundtrip",
      phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["x"] }],
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    await ctrl.result;
    const loaded = await exec.loadLongHorizonCheckpoint("load-roundtrip");
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.checkpoint.runId).toBe("load-roundtrip");
      expect(loaded.checkpoint.status).toBe("completed");
    }
  });

  it("loadLongHorizonCheckpoint returns ok:false for an unknown runId (honest)", async () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const loaded = await exec.loadLongHorizonCheckpoint("never-ran");
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.error).toMatch(/no checkpoint/);
  });

  it("a failing sub-agent transitions the run to status=failed", async () => {
    const exec = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const failingAgent: SubAgentFn = async (input) =>
      input.subAgentIndex === 0
        ? { ok: false, output: "", error: "synthetic failure" }
        : { ok: true, output: "fine" };
    const ctrl = exec.runLongHorizon({
      runId: "failing-run",
      phases: [{ name: "p1", subAgentCount: 2, subAgentInputs: ["a", "b"] }],
      subAgent: failingAgent,
    });
    const ckpt = await ctrl.result;
    expect(ckpt.status).toBe("failed");
    expect(ckpt.completedPhases[0]?.subAgentResults[0]?.ok).toBe(false);
  });
});

// ── Per-instance isolation (QB #7) ──────────────────────────────

describe("Long-Horizon wire — per-instance state isolation", () => {
  it("two concurrent executors produce independent controllers + checkpoints", async () => {
    const execA = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const execB = new AutonomousExecutor({ longHorizon: { enabled: true } });
    const ctrlA = execA.runLongHorizon({
      runId: "iso-A",
      phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["a"] }],
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    const ctrlB = execB.runLongHorizon({
      runId: "iso-B",
      phases: [{ name: "p1", subAgentCount: 1, subAgentInputs: ["b"] }],
      subAgent: AutonomousExecutor.buildEchoSubAgent(),
    });
    expect(ctrlA).not.toBe(ctrlB);
    expect(ctrlA.runId).not.toBe(ctrlB.runId);
    const [ckptA, ckptB] = await Promise.all([ctrlA.result, ctrlB.result]);
    expect(ckptA.runId).toBe("iso-A");
    expect(ckptB.runId).toBe("iso-B");
    expect(existsSync(join(tmpHome, "long-horizon-checkpoints", "iso-A.json"))).toBe(true);
    expect(existsSync(join(tmpHome, "long-horizon-checkpoints", "iso-B.json"))).toBe(true);
  });

  it("buildEchoSubAgent is deterministic and parameter-faithful", async () => {
    const agent = AutonomousExecutor.buildEchoSubAgent();
    const r1 = await agent({ phaseName: "phaseX", subAgentIndex: 3, prompt: "hello" });
    expect(r1.ok).toBe(true);
    expect(r1.output).toContain("phase=phaseX");
    expect(r1.output).toContain("idx=3");
    expect(r1.output).toContain("prompt=hello");
    const r2 = await agent({ phaseName: "phaseX", subAgentIndex: 3, prompt: "hello" });
    expect(r2.output).toBe(r1.output); // deterministic
  });
});

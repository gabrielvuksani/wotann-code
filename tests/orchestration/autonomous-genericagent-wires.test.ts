/**
 * Wire-tests for the 5 GenericAgent zombie-primitive integrations into
 * AutonomousExecutor (src/orchestration/autonomous.ts).
 *
 * Each describe block covers one wire (quality bar #14 — real-code-path
 * tests, not pure-grep verification):
 *
 *  1. TurnCounter           — src/loop/tool-description-reset.ts
 *  2. SOPCompletionGate     — src/skills/sop-completion-gate.ts
 *  3. renderSOPTemplate     — src/skills/sop-template.ts
 *  4. HistoryDeduper        — src/skills/history-deduper.ts
 *  5. runTextgradRefinement — src/orchestration/textgrad-refinement.ts
 *
 * Each wire is verified for:
 *   - opt-in behavior (default OFF: no observable behavior change)
 *   - fire-when-enabled (the wire actually invokes the primitive)
 *   - error isolation (a primitive failure must not regress the run)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousExecutor } from "../../src/orchestration/autonomous.js";
import type { TrajectoryStep, CrystallizeResult } from "../../src/recipes/sop-crystallizer.js";
import type { TextGradLlm, TaskInstance } from "../../src/optimize/textgrad-types.js";

// ────────────────────────────────────────────────────────────────────
// Test helpers
// ────────────────────────────────────────────────────────────────────

/** Returns a verifier that always passes — used for success-branch tests. */
const allPassVerifier = async () => ({
  testsPass: true,
  typecheckPass: true,
  lintPass: true,
  output: "",
});

/** Returns an executor that returns a canned output. */
const cannedExecutor =
  (output: string = "Done", costUsd = 0.01, tokensUsed = 100) =>
  async () => ({ output, costUsd, tokensUsed });

/** A simple 5-step success trajectory that passes default crystallizer thresholds. */
function fiveStepSuccess(): TrajectoryStep[] {
  return [
    { tool: "read", args: { path: "src/foo.ts" }, outcome: "success", resultSummary: "200 LOC" },
    { tool: "grep", args: { pattern: "TODO" }, outcome: "success", resultSummary: "4 hits" },
    { tool: "edit", args: { path: "src/foo.ts" }, outcome: "success" },
    { tool: "bash", args: { cmd: "npm run typecheck" }, outcome: "success", resultSummary: "ok" },
    { tool: "bash", args: { cmd: "npm test" }, outcome: "success", resultSummary: "all green" },
  ];
}

// ────────────────────────────────────────────────────────────────────
// Wire #1 — TurnCounter (tool-description-reset)
// ────────────────────────────────────────────────────────────────────

describe("AutonomousExecutor × TurnCounter wire", () => {
  it("does NOT instantiate the counter when toolDescriptionResetTurns is undefined", async () => {
    // Backward-compat: default config never fires onToolDescriptionReset.
    let resetCount = 0;
    const executor = new AutonomousExecutor({ maxCycles: 5 });
    const result = await executor.execute(
      "task without counter",
      cannedExecutor(),
      allPassVerifier,
      {
        onToolDescriptionReset: () => {
          resetCount++;
        },
      },
    );
    expect(result.success).toBe(true);
    expect(resetCount).toBe(0);
  });

  it("fires onToolDescriptionReset on the configured boundary", async () => {
    // With interval=2 and maxCycles=10 we hit boundaries at turns 2,4,6...
    // The run exits on the FIRST passing cycle though, so only the first
    // boundary that occurs within those cycles can fire. Use interval=1
    // to guarantee one fire on the very first cycle.
    const resetTurns: number[] = [];
    const executor = new AutonomousExecutor({
      maxCycles: 3,
      toolDescriptionResetTurns: 1,
    });
    const result = await executor.execute("task with counter", cannedExecutor(), allPassVerifier, {
      onToolDescriptionReset: (turnCount) => {
        resetTurns.push(turnCount);
      },
    });
    expect(result.success).toBe(true);
    expect(resetTurns.length).toBeGreaterThanOrEqual(1);
    expect(resetTurns[0]).toBe(1);
  });

  it("does not crash when the reset hook throws", async () => {
    // A misbehaving hook must NEVER fail the parent run.
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      toolDescriptionResetTurns: 1,
    });
    const result = await executor.execute("hook throws", cannedExecutor(), allPassVerifier, {
      onToolDescriptionReset: () => {
        throw new Error("simulated cache-clear failure");
      },
    });
    expect(result.success).toBe(true);
  });
});

// ────────────────────────────────────────────────────────────────────
// Wire #2 — SOPCompletionGate (sop-completion-gate)
// ────────────────────────────────────────────────────────────────────

describe("AutonomousExecutor × SOPCompletionGate wire", () => {
  it("default config does NOT enforce the closeout (backward-compat)", async () => {
    // No flag → success exits immediately, no closeout enforcement.
    let missingCalled = 0;
    const executor = new AutonomousExecutor({ maxCycles: 3 });
    const result = await executor.execute(
      "task without sop gate",
      cannedExecutor(),
      allPassVerifier,
      {
        onSOPCloseoutMissing: () => {
          missingCalled++;
        },
      },
    );
    expect(result.success).toBe(true);
    expect(missingCalled).toBe(0);
  });

  it("emits onSOPCloseoutMissing when enforceSOPCloseout=true and gate is incomplete", async () => {
    // Gate is fresh (no recordSOPStep callback supplied), so closeout
    // is missing every cycle — the run loops until maxCycles exhausts.
    const missing: { next: string; cycle: number }[] = [];
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      enforceSOPCloseout: true,
    });
    const result = await executor.execute("task with sop gate", cannedExecutor(), allPassVerifier, {
      onSOPCloseoutMissing: (next, cycle) => {
        missing.push({ next, cycle });
      },
    });
    // Run should NOT exit success — gate blocked.
    expect(result.success).toBe(false);
    expect(result.exitReason).toBe("max-cycles");
    // First missing call should be the first step in the sequence.
    expect(missing.length).toBeGreaterThanOrEqual(1);
    expect(missing[0]?.next).toBe("update_working_checkpoint");
  });

  it("allows success when all 3 closeout steps are recorded in order", async () => {
    // Caller drives recordSOPStep in canonical order across cycles.
    const sequence = ["update_working_checkpoint", "complete_task", "set_todo"] as const;
    let stepIdx = 0;
    const executor = new AutonomousExecutor({
      maxCycles: 5,
      enforceSOPCloseout: true,
    });
    const result = await executor.execute("close out properly", cannedExecutor(), allPassVerifier, {
      recordSOPStep: async () => {
        const step = sequence[stepIdx] ?? null;
        stepIdx++;
        return step;
      },
    });
    expect(result.success).toBe(true);
    expect(result.exitReason).toBe("tests-pass");
  });
});

// ────────────────────────────────────────────────────────────────────
// Wire #3 — renderSOPTemplate (sop-template)
// ────────────────────────────────────────────────────────────────────

describe("AutonomousExecutor × renderSOPTemplate wire", () => {
  let skillsDir: string;

  beforeEach(() => {
    skillsDir = mkdtempSync(join(tmpdir(), "autonomous-sop-template-"));
  });

  afterEach(() => {
    rmSync(skillsDir, { recursive: true, force: true });
  });

  it("formats the trajectory through the canonical 4-section template (default ON)", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 3,
      sopCrystallization: { enabled: true, skillsDir },
      // useSOPTemplate defaults to true; explicit for clarity:
      useSOPTemplate: true,
    });

    const results: CrystallizeResult[] = [];

    await executor.execute("Fix the foo bug", cannedExecutor(), allPassVerifier, {
      getSopTrajectory: async () => ({
        trajectory: fiveStepSuccess(),
        taskSummary: "fix the foo bug",
      }),
      onSopCrystallize: (r) => results.push(r),
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.filePath).toBeDefined();
    // The crystallized file should contain the 4 canonical section
    // headers AND the per-step bullet shape produced by our wire.
    const filePath = results[0]?.filePath!;
    expect(existsSync(filePath)).toBe(true);
    const content = readFileSync(filePath, "utf-8");
    expect(content).toContain("## Start");
    expect(content).toContain("## Choose");
    expect(content).toContain("## Execute");
    expect(content).toContain("## Finalize");
    // The step lines we synthesize include `[ok]` or `[failed]` tags
    // followed by the result summary. 5/5 successes here.
    expect(content).toContain("[ok]");
    expect(content).toContain("5/5 steps succeeded");
  });

  it("preserves raw taskSummary when useSOPTemplate=false", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      sopCrystallization: { enabled: true, skillsDir },
      useSOPTemplate: false,
    });

    const results: CrystallizeResult[] = [];

    await executor.execute("Fix the foo bug", cannedExecutor(), allPassVerifier, {
      getSopTrajectory: async () => ({
        trajectory: fiveStepSuccess(),
        taskSummary: "verbatim summary line",
      }),
      onSopCrystallize: (r) => results.push(r),
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(true);
    const content = readFileSync(results[0]!.filePath!, "utf-8");
    // The 4-section template headers should NOT appear when disabled.
    expect(content).not.toContain("## Start");
    expect(content).not.toContain("## Finalize");
  });
});

// ────────────────────────────────────────────────────────────────────
// Wire #4 — HistoryDeduper (history-deduper)
// ────────────────────────────────────────────────────────────────────

describe("AutonomousExecutor × HistoryDeduper wire", () => {
  let tempHome: string;
  let prevHome: string | undefined;

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), "autonomous-deduper-"));
    prevHome = process.env["WOTANN_HOME"];
    process.env["WOTANN_HOME"] = tempHome;
  });

  afterEach(() => {
    if (prevHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = prevHome;
    }
    rmSync(tempHome, { recursive: true, force: true });
  });

  it("default config does NOT consult the deduper (backward-compat)", async () => {
    let dupCalled = 0;
    const executor = new AutonomousExecutor({ maxCycles: 2 });
    const result = await executor.execute(
      "uncontested task",
      cannedExecutor(),
      allPassVerifier,
      {
        onTaskHistoryDuplicate: () => {
          dupCalled++;
          return "abort";
        },
      },
    );
    expect(result.success).toBe(true);
    expect(dupCalled).toBe(0);
  });

  it("records taskKey on success when dedupeTaskHistory=true", async () => {
    // Run once. Then call .entries() on a fresh deduper — should see our key.
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      dedupeTaskHistory: true,
    });
    await executor.execute("scan-repo", cannedExecutor(), allPassVerifier);
    // Import the deduper fresh and check the on-disk state.
    const { HistoryDeduper } = await import("../../src/skills/history-deduper.js");
    const fresh = new HistoryDeduper();
    const entries = fresh.entries();
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[entries.length - 1]?.taskKey).toBe("scan-repo");
  });

  it("triggers onTaskHistoryDuplicate when same key runs 3 times back-to-back", async () => {
    // Pre-seed the history with 3 entries of the same key.
    const { HistoryDeduper } = await import("../../src/skills/history-deduper.js");
    const deduper = new HistoryDeduper();
    deduper.record("thrashing-task");
    deduper.record("thrashing-task");
    deduper.record("thrashing-task");

    const dupKeys: string[] = [];
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      dedupeTaskHistory: true,
    });
    const result = await executor.execute(
      "thrashing-task",
      cannedExecutor(),
      allPassVerifier,
      {
        onTaskHistoryDuplicate: (key) => {
          dupKeys.push(key);
          return "proceed";
        },
      },
    );
    expect(dupKeys).toContain("thrashing-task");
    expect(result.success).toBe(true); // proceeded, so still successful
  });

  it("aborts the run when onTaskHistoryDuplicate returns 'abort'", async () => {
    const { HistoryDeduper } = await import("../../src/skills/history-deduper.js");
    const deduper = new HistoryDeduper();
    deduper.record("thrashing-task");
    deduper.record("thrashing-task");
    deduper.record("thrashing-task");

    const executor = new AutonomousExecutor({
      maxCycles: 2,
      dedupeTaskHistory: true,
    });
    const result = await executor.execute(
      "thrashing-task",
      cannedExecutor(),
      allPassVerifier,
      {
        onTaskHistoryDuplicate: () => "abort",
      },
    );
    expect(result.success).toBe(false);
    expect(result.exitReason).toBe("cancelled");
  });
});

// ────────────────────────────────────────────────────────────────────
// Wire #5 — runTextgradRefinement (textgrad-refinement)
// ────────────────────────────────────────────────────────────────────

describe("AutonomousExecutor × runTextgradRefinement wire", () => {
  /** Stub critic LLM that returns a parseable critique with high confidence. */
  const stubCritic: TextGradLlm = {
    name: "stub-critic",
    query: async () =>
      JSON.stringify({
        failureDescription: "output is too short",
        suggestedEdit: "be more verbose",
        confidence: 0.9,
      }),
  };

  it("does NOT invoke refinement when useTextgradRefinement is false (default)", async () => {
    let refinementCalled = 0;
    const executor = new AutonomousExecutor({ maxCycles: 2 });
    const result = await executor.execute("task no refinement", cannedExecutor(), allPassVerifier, {
      getTextgradRefinementOpts: async () => {
        refinementCalled++;
        return null;
      },
    });
    expect(result.success).toBe(true);
    expect(refinementCalled).toBe(0);
  });

  it("invokes runTextgradRefinement on success when enabled + opts supplied", async () => {
    let observed = false;
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      useTextgradRefinement: true,
    });
    const result = await executor.execute("task with refinement", cannedExecutor(), allPassVerifier, {
      getTextgradRefinementOpts: async (finalOutput) => ({
        originalSolution: finalOutput,
        // Score = 1 means perfect — refinement converges immediately.
        evaluator: async () => 1,
        modifier: async (prompt: string) => prompt,
        opts: {
          criticLlm: stubCritic,
          trainingSet: [{ id: "t1", input: "ping" }],
          // Tight loop so the test finishes fast.
          maxIterations: 1,
        },
      }),
      onTextgradRefinement: (r) => {
        observed = true;
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(typeof r.summary.bestScore).toBe("number");
        }
      },
    });
    expect(result.success).toBe(true);
    expect(observed).toBe(true);
  });

  it("reports failure via onTextgradRefinement when refinement throws", async () => {
    const reports: Array<{ ok: boolean; reason?: string }> = [];
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      useTextgradRefinement: true,
    });
    const result = await executor.execute(
      "task with throwy refinement",
      cannedExecutor(),
      allPassVerifier,
      {
        getTextgradRefinementOpts: async () => {
          throw new Error("simulated opts provider failure");
        },
        onTextgradRefinement: (r) => {
          reports.push({ ok: r.ok, reason: r.ok ? undefined : r.reason });
        },
      },
    );
    // The run still succeeds — refinement errors never regress a pass.
    expect(result.success).toBe(true);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.ok).toBe(false);
    expect(reports[0]?.reason).toContain("getTextgradRefinementOpts threw");
  });
});

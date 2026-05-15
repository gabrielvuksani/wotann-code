/**
 * Wire-test for src/recipes/sop-crystallizer.ts integration with
 * AutonomousExecutor.
 *
 * Covers the contract that promotes a passing autopilot run into a
 * SKILL.md under `<skillsDir>/<task-slug>.md` (WOTANN quality bar #14
 * — real wiring, not pure-grep):
 *  - executor CALLS crystallizeSop on the success exit branch when
 *    `config.sopCrystallization.enabled` is true
 *  - executor DOES NOT call crystallizeSop when the option is absent
 *    (backward-compat invariant — previous-behavior preserved)
 *  - executor DOES NOT call crystallizeSop on failure exits
 *  - `onSopCrystallize` fires on every success path (eligible or
 *    skipped) when enabled — honest stubs, no silent no-ops
 *  - `getSopTrajectory` override is respected when supplied
 *  - default trajectory synthesis runs when no override is provided
 *  - thrown errors inside crystallizeSop DO NOT regress a passing run
 *  - skillsDir precedence: per-call > config > default
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomousExecutor } from "../../src/orchestration/autonomous.js";
import type { CrystallizeResult, TrajectoryStep } from "../../src/recipes/sop-crystallizer.js";

let skillsDir: string;

beforeEach(() => {
  skillsDir = mkdtempSync(join(tmpdir(), "autonomous-sop-wire-"));
});

afterEach(() => {
  rmSync(skillsDir, { recursive: true, force: true });
});

function fiveStepSuccess(): TrajectoryStep[] {
  return [
    { tool: "read", args: { path: "src/foo.ts" }, outcome: "success", resultSummary: "200 LOC" },
    { tool: "grep", args: { pattern: "TODO" }, outcome: "success", resultSummary: "4 hits" },
    { tool: "edit", args: { path: "src/foo.ts" }, outcome: "success" },
    { tool: "bash", args: { cmd: "npm run typecheck" }, outcome: "success", resultSummary: "ok" },
    { tool: "bash", args: { cmd: "npm test" }, outcome: "success", resultSummary: "all green" },
  ];
}

describe("AutonomousExecutor × sop-crystallizer wire-up", () => {
  it("calls crystallizeSop on success when sopCrystallization.enabled=true", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 3,
      sopCrystallization: { enabled: true, skillsDir },
    });

    const results: CrystallizeResult[] = [];

    const result = await executor.execute(
      "Fix the foo bug end-to-end",
      async () => ({ output: "Fixed it", costUsd: 0.01, tokensUsed: 100 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getSopTrajectory: async () => ({
          trajectory: fiveStepSuccess(),
          taskSummary: "fix the foo bug end to end",
        }),
        onSopCrystallize: (r) => results.push(r),
      },
    );

    expect(result.success).toBe(true);
    expect(result.exitReason).toBe("tests-pass");
    expect(results).toHaveLength(1);
    // 5-step success trajectory meets default thresholds (minSteps=3,
    // minSuccessRate=0.8) so we expect a real write — not a skip.
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.skipped).toBeUndefined();
    expect(results[0]?.filePath).toBeDefined();
    // File should land in our temp skillsDir.
    expect(results[0]?.filePath).toContain(skillsDir);

    // The SKILL.md should exist on disk.
    const files = readdirSync(skillsDir);
    expect(files.length).toBe(1);
    const content = readFileSync(join(skillsDir, files[0]!), "utf-8");
    expect(content).toContain("source: sop-crystallizer");
    expect(content).toContain("# fix the foo bug end to end");
  });

  it("does NOT call crystallizeSop when sopCrystallization is undefined (backward-compat)", async () => {
    const executor = new AutonomousExecutor({ maxCycles: 2 });

    let crystallizeCalled = 0;

    const result = await executor.execute(
      "Simple task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getSopTrajectory: async () => {
          crystallizeCalled++;
          return {
            trajectory: fiveStepSuccess(),
            taskSummary: "simple task",
          };
        },
        onSopCrystallize: () => {
          crystallizeCalled++;
        },
      },
    );

    expect(result.success).toBe(true);
    // Provider should NEVER be invoked when the option is absent.
    expect(crystallizeCalled).toBe(0);
    // skillsDir should remain empty.
    expect(readdirSync(skillsDir)).toHaveLength(0);
  });

  it("does NOT call crystallizeSop on failed runs (max-cycles exit)", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      sopCrystallization: { enabled: true, skillsDir },
    });

    let crystallizeCalled = 0;

    const result = await executor.execute(
      "Impossible task",
      async () => ({ output: "Still broken", costUsd: 0, tokensUsed: 0 }),
      async () => ({
        testsPass: false,
        typecheckPass: false,
        lintPass: true,
        output: "still failing",
      }),
      {
        getSopTrajectory: async () => {
          crystallizeCalled++;
          return {
            trajectory: fiveStepSuccess(),
            taskSummary: "impossible task",
          };
        },
        onSopCrystallize: () => {
          crystallizeCalled++;
        },
      },
    );

    expect(result.success).toBe(false);
    expect(result.exitReason).not.toBe("tests-pass");
    expect(crystallizeCalled).toBe(0);
    expect(readdirSync(skillsDir)).toHaveLength(0);
  });

  it("synthesizes a default trajectory when getSopTrajectory is omitted", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 3,
      sopCrystallization: { enabled: true, skillsDir },
    });

    const results: CrystallizeResult[] = [];

    await executor.execute(
      "Task with default trajectory synthesis",
      async () => ({ output: "Done", costUsd: 0.01, tokensUsed: 100 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        onSopCrystallize: (r) => results.push(r),
      },
    );

    expect(results).toHaveLength(1);
    // Default synthesizer produces 1 cycle-step from 1 cycle. That's
    // BELOW the minSteps=3 threshold so we expect a skip — and that
    // skip surfaces as `{ok:true, skipped:true, reason}`.
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.skipped).toBe(true);
    expect(results[0]?.reason).toContain("minSteps");
    // No file should be written.
    expect(readdirSync(skillsDir)).toHaveLength(0);
  });

  it("surfaces ineligible runs via onSopCrystallize callback (no silent no-op)", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      sopCrystallization: { enabled: true, skillsDir },
    });

    const results: CrystallizeResult[] = [];

    await executor.execute(
      "Tiny task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getSopTrajectory: async () => ({
          // 2 steps — below minSteps=3 threshold.
          trajectory: [
            { tool: "read", args: { path: "x" }, outcome: "success" },
            { tool: "write", args: { path: "x" }, outcome: "success" },
          ],
          taskSummary: "tiny task",
        }),
        onSopCrystallize: (r) => results.push(r),
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.skipped).toBe(true);
    expect(results[0]?.reason).toContain("minSteps");
  });

  it("survives crystallizeSop errors without failing the parent run", async () => {
    const executor = new AutonomousExecutor({
      maxCycles: 2,
      sopCrystallization: { enabled: true, skillsDir },
    });

    const results: CrystallizeResult[] = [];

    const result = await executor.execute(
      "Throwy task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getSopTrajectory: async () => {
          throw new Error("simulated trajectory provider failure");
        },
        onSopCrystallize: (r) => results.push(r),
      },
    );

    // Crystallization failure MUST NOT regress the parent run.
    expect(result.success).toBe(true);
    expect(result.exitReason).toBe("tests-pass");
    // The callback should still be invoked with an ok:false signal.
    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.reason).toContain("sop-crystallizer threw");
  });

  it("respects per-call skillsDir override on the trajectory package", async () => {
    const override = mkdtempSync(join(tmpdir(), "autonomous-sop-override-"));
    try {
      const executor = new AutonomousExecutor({
        maxCycles: 2,
        sopCrystallization: { enabled: true, skillsDir }, // Config default
      });

      const results: CrystallizeResult[] = [];

      await executor.execute(
        "Per-call override task",
        async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
        async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
        {
          getSopTrajectory: async () => ({
            trajectory: fiveStepSuccess(),
            taskSummary: "per call override task",
            skillsDir: override, // Per-call override wins
          }),
          onSopCrystallize: (r) => results.push(r),
        },
      );

      expect(results).toHaveLength(1);
      expect(results[0]?.ok).toBe(true);
      // File should land in override dir, NOT the config skillsDir.
      expect(results[0]?.filePath).toContain(override);
      expect(results[0]?.filePath).not.toContain(skillsDir);
      expect(readdirSync(skillsDir)).toHaveLength(0);
      expect(readdirSync(override)).toHaveLength(1);
    } finally {
      rmSync(override, { recursive: true, force: true });
    }
  });
});

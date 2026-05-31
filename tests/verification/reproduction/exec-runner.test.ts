import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildExecReplayRunner } from "../../../src/verification/reproduction/exec-runner.js";
import { runReplay } from "../../../src/verification/reproduction/replay-runner.js";
import { reproduceRun } from "../../../src/verification/reproduction/reproduce.js";

const claimed = { testsPass: true, typecheckPass: true, lintPass: true };

/**
 * QB#21 "test for real": these spawn ACTUAL node subprocesses (not stubs) and
 * assert the production runner captures real exit codes and that the full loop
 * catches a real false claim.
 */
describe("buildExecReplayRunner (REAL subprocess execution)", () => {
  it("captures a real exit code of 0 (claimed pass reproduces)", async () => {
    const runner = buildExecReplayRunner();
    const dir = mkdtempSync(join(tmpdir(), "wotann-exec-"));
    try {
      const observed = await runReplay(
        { checkoutDir: dir, commands: { test: [process.execPath, "-e", "process.exit(0)"] } },
        runner,
      );
      expect(observed.testsPass).toBe(true);
      expect(observed.infraError).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a real non-zero exit makes reproduceRun return 'contradicted' against a claimed pass", async () => {
    const runner = buildExecReplayRunner();
    const dir = mkdtempSync(join(tmpdir(), "wotann-exec-"));
    try {
      const out = await reproduceRun(
        {
          claimed,
          changedPaths: ["src/a.ts"],
          checkoutDir: dir,
          commands: { test: [process.execPath, "-e", "process.exit(1)"] },
          diffText: "diff --git a/src/a.ts b/src/a.ts",
        },
        { replay: runner },
      );
      expect(out.result.verdict).toBe("contradicted");
      expect(out.proof.chainExport.valid).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

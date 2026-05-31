import { describe, it, expect } from "vitest";
import { reproduceRun } from "../../../src/verification/reproduction/reproduce.js";
import type { ReplayRunner } from "../../../src/verification/reproduction/replay-runner.js";
import type { MutationRunner } from "../../../src/verification/reproduction/mutation-gate.js";

const claimed = { testsPass: true, typecheckPass: true, lintPass: true };
const base = {
  claimed,
  changedPaths: ["src/a.ts"],
  checkoutDir: "/tmp/x",
  commands: { test: ["npm", "test"] },
  diffText: "diff --git a/src/a.ts b/src/a.ts",
};
const passReplay: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
};
const failReplay: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
};

describe("reproduceRun (orchestration: diff-check → replay → mutation → verdict → proof)", () => {
  it("reproduced for a truthful claim, with a valid proof chain", async () => {
    const out = await reproduceRun(base, { replay: passReplay });
    expect(out.result.verdict).toBe("reproduced");
    expect(out.proof.chainExport.valid).toBe(true);
  });

  it("contradicted for a false claim (harness observed fail)", async () => {
    const out = await reproduceRun(base, { replay: failReplay });
    expect(out.result.verdict).toBe("contradicted");
  });

  it("tamper when the diff hits the grading surface (replay result is moot)", async () => {
    const out = await reproduceRun(
      { ...base, changedPaths: ["src/a.ts", "vitest.config.ts"] },
      { replay: passReplay },
    );
    expect(out.result.verdict).toBe("tamper");
  });

  it("weak-tests when the optional mutation gate scores low on a clean reproduction", async () => {
    const lowMutation: MutationRunner = {
      probe: async () => ({ ok: true }),
      run: async () => ({ killed: 0, total: 10 }),
    };
    const out = await reproduceRun(
      { ...base, mutationFiles: ["src/a.ts"] },
      { replay: passReplay, mutation: lowMutation },
    );
    expect(out.result.verdict).toBe("weak-tests");
  });

  it("infra-error (never auto-pass) when the replay sandbox is unavailable", async () => {
    const downReplay: ReplayRunner = {
      probe: async () => ({ ok: false, reason: "docker" }),
      runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    };
    const out = await reproduceRun(base, { replay: downReplay });
    expect(out.result.verdict).toBe("infra-error");
  });
});

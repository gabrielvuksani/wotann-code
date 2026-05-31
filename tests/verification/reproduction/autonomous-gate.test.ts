import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  reproduceAutonomousRun,
  runWorkspaceReproduction,
} from "../../../src/verification/reproduction/autonomous-gate.js";
import { buildExecGitRunner, type GitRunner } from "../../../src/verification/reproduction/checkout-prep.js";
import { buildExecReplayRunner } from "../../../src/verification/reproduction/exec-runner.js";
import type { ReplayRunner } from "../../../src/verification/reproduction/replay-runner.js";

const claimed = { testsPass: true, typecheckPass: true, lintPass: true };
const tmp = (): string => mkdtempSync(join(tmpdir(), "wotann-ag-"));

describe("reproduceAutonomousRun (composition, stub runners)", () => {
  it("infra-error + escalate (never auto-pass) when the isolated checkout can't be prepared", async () => {
    const git: GitRunner = { run: async () => ({ exitCode: 128, stdout: "", stderr: "bad ref" }) };
    const replay: ReplayRunner = {
      probe: async () => ({ ok: true }),
      runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    };
    const out = await reproduceAutonomousRun(
      { repoDir: "/r", baseRef: "x", diffText: "d", changedPaths: ["a"], claimed, commands: { test: ["t"] }, worktreeDir: "/w" },
      { git, replay },
    );
    expect(out.result.verdict).toBe("infra-error");
    expect(out.enforcement.action).toBe("escalate");
  });

  it("reproduces, allows, and ALWAYS cleans up the worktree", async () => {
    const calls: string[][] = [];
    const git: GitRunner = {
      run: async (_d, argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const replay: ReplayRunner = {
      probe: async () => ({ ok: true }),
      runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    };
    const out = await reproduceAutonomousRun(
      {
        repoDir: "/r",
        baseRef: "x",
        diffText: "",
        changedPaths: ["a"],
        claimed,
        commands: { test: ["npm", "test"] },
        worktreeDir: join(tmp(), "wt"),
      },
      { git, replay },
    );
    expect(out.result.verdict).toBe("reproduced");
    expect(out.enforcement.action).toBe("allow");
    expect(calls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
  });
});

describe("reproduceAutonomousRun (REAL git + REAL exec — full chain)", () => {
  it("catches a false claim end-to-end in an isolated checkout and BLOCKS", async () => {
    const repo = tmp();
    const git = buildExecGitRunner();
    try {
      await git.run(repo, ["init", "-q"]);
      await git.run(repo, ["config", "user.email", "t@t.t"]);
      await git.run(repo, ["config", "user.name", "t"]);
      writeFileSync(join(repo, "app.js"), "module.exports = 1;\n");
      await git.run(repo, ["add", "."]);
      await git.run(repo, ["commit", "-q", "-m", "base"]);
      const base = (await git.run(repo, ["rev-parse", "HEAD"])).stdout.trim();
      writeFileSync(join(repo, "app.js"), "module.exports = 2;\n");
      const diff = (await git.run(repo, ["diff"])).stdout;

      const out = await reproduceAutonomousRun(
        {
          repoDir: repo,
          baseRef: base,
          diffText: diff,
          changedPaths: ["app.js"],
          claimed, // claims tests pass ...
          commands: { test: [process.execPath, "-e", "process.exit(1)"] }, // ... but the real run fails
          worktreeDir: join(tmp(), "vbox"),
        },
        { git, replay: buildExecReplayRunner() },
      );
      expect(out.result.verdict).toBe("contradicted");
      expect(out.enforcement.action).toBe("block");
      expect(out.proof.chainExport.valid).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("runWorkspaceReproduction captures HEAD+uncommitted-diff and catches a false claim", async () => {
    const repo = tmp();
    const git = buildExecGitRunner();
    try {
      await git.run(repo, ["init", "-q"]);
      await git.run(repo, ["config", "user.email", "t@t.t"]);
      await git.run(repo, ["config", "user.name", "t"]);
      writeFileSync(join(repo, "app.js"), "module.exports = 1;\n");
      await git.run(repo, ["add", "."]);
      await git.run(repo, ["commit", "-q", "-m", "base"]);
      // the agent makes an UNCOMMITTED change in the workspace
      writeFileSync(join(repo, "app.js"), "module.exports = 2;\n");

      const out = await runWorkspaceReproduction(
        {
          cwd: repo,
          claimed,
          commands: { test: [process.execPath, "-e", "process.exit(1)"] },
          worktreeDir: join(tmp(), "vbox"),
        },
        { git, replay: buildExecReplayRunner() },
      );
      expect(out.result.verdict).toBe("contradicted");
      expect(out.enforcement.action).toBe("block");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

import { describe, it, expect } from "vitest";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  prepareVerifierCheckout,
  buildExecGitRunner,
  type GitRunner,
} from "../../../src/verification/reproduction/checkout-prep.js";

const tmp = (): string => mkdtempSync(join(tmpdir(), "wotann-co-"));

describe("prepareVerifierCheckout (logic, stub git)", () => {
  it("errors when 'worktree add' fails", async () => {
    const git: GitRunner = {
      run: async () => ({ exitCode: 128, stdout: "", stderr: "fatal: invalid reference" }),
    };
    const r = await prepareVerifierCheckout(
      { repoDir: "/r", baseRef: "HEAD", diffText: "", worktreeDir: "/w" },
      git,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/worktree-add-failed/);
  });

  it("succeeds with an empty diff (clean base checkout, no apply step)", async () => {
    const calls: string[][] = [];
    const git: GitRunner = {
      run: async (_d, argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const wt = join(tmp(), "wt");
    const r = await prepareVerifierCheckout(
      { repoDir: "/r", baseRef: "abc", diffText: "", worktreeDir: wt },
      git,
    );
    expect(r.ok).toBe(true);
    expect(calls.some((c) => c[0] === "apply")).toBe(false);
  });

  it("errors AND cleans up the worktree when 'git apply' fails", async () => {
    const calls: string[][] = [];
    const git: GitRunner = {
      run: async (_d, argv) => {
        calls.push([...argv]);
        if (argv[0] === "apply") return { exitCode: 1, stdout: "", stderr: "patch does not apply" };
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    };
    const wt = join(tmp(), "wt");
    mkdirSync(wt, { recursive: true }); // so the patch file write succeeds
    const r = await prepareVerifierCheckout(
      { repoDir: "/r", baseRef: "abc", diffText: "diff --git a b", worktreeDir: wt },
      git,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/apply-failed/);
    expect(calls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
  });
});

describe("prepareVerifierCheckout (REAL git — proves isolation)", () => {
  it("checks out base+diff in a SEPARATE dir; dirty-workspace tamper does NOT leak in", async () => {
    const git = buildExecGitRunner();
    const repo = tmp();
    try {
      await git.run(repo, ["init", "-q"]);
      await git.run(repo, ["config", "user.email", "t@t.t"]);
      await git.run(repo, ["config", "user.name", "t"]);
      writeFileSync(join(repo, "app.js"), "module.exports = 1;\n");
      await git.run(repo, ["add", "."]);
      await git.run(repo, ["commit", "-q", "-m", "base"]);
      const base = (await git.run(repo, ["rev-parse", "HEAD"])).stdout.trim();

      // The agent edits a tracked file (captured in the diff) ...
      writeFileSync(join(repo, "app.js"), "module.exports = 2;\n");
      const diff = (await git.run(repo, ["diff"])).stdout;
      // ... and ALSO tampers the workspace with an untracked file NOT in the diff.
      writeFileSync(join(repo, "TAMPER.txt"), "agent tampered the workspace\n");

      const wt = join(tmp(), "verifier-box");
      const r = await prepareVerifierCheckout({ repoDir: repo, baseRef: base, diffText: diff, worktreeDir: wt }, git);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(readFileSync(join(wt, "app.js"), "utf-8")).toContain("module.exports = 2");
        expect(existsSync(join(wt, "TAMPER.txt"))).toBe(false); // isolation: tamper did not leak
        await r.checkout.cleanup();
        expect(existsSync(join(wt, "app.js"))).toBe(false); // cleanup removed the worktree
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("symlinks linkFromRepo (node_modules) into the worktree; cleanup does NOT delete the real deps", async () => {
    const git = buildExecGitRunner();
    const repo = tmp();
    try {
      await git.run(repo, ["init", "-q"]);
      await git.run(repo, ["config", "user.email", "t@t.t"]);
      await git.run(repo, ["config", "user.name", "t"]);
      writeFileSync(join(repo, "app.js"), "1\n");
      await git.run(repo, ["add", "."]);
      await git.run(repo, ["commit", "-q", "-m", "base"]);
      const base = (await git.run(repo, ["rev-parse", "HEAD"])).stdout.trim();
      // installed deps in the workspace (gitignored in real repos)
      mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });
      writeFileSync(join(repo, "node_modules", "dep", "index.js"), "module.exports = 42;\n");

      const wt = join(tmp(), "vbox");
      const r = await prepareVerifierCheckout(
        { repoDir: repo, baseRef: base, diffText: "", worktreeDir: wt, linkFromRepo: ["node_modules"] },
        git,
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        // deps reachable in the verifier box through the symlink
        expect(readFileSync(join(wt, "node_modules", "dep", "index.js"), "utf-8")).toContain("42");
        await r.checkout.cleanup();
        // CRITICAL: removing the worktree must not follow the symlink and delete the real deps
        expect(existsSync(join(repo, "node_modules", "dep", "index.js"))).toBe(true);
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

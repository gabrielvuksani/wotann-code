/**
 * Tests for `addGitSource` — the Wave 9.x bridge that wires
 * `parseGitSource` + `fetchGitSource` (from marketplace-source-git.ts)
 * into the SkillMarketplace registry so codex-style `owner/repo[@ref]`
 * specs become discoverable items.
 *
 * Coverage matrix:
 *   - Parse failure (malformed spec) surfaces as `{ok:false, error}`
 *     with the parser's exact diagnostic.
 *   - Fetch failure (mock execFile returns non-zero) surfaces as
 *     `{ok:false}` with git's stderr embedded — never throws.
 *   - Happy path: stubbed execFile populates a fixture SKILL.md at the
 *     dest dir; addGitSource succeeds AND the registry's `search()`
 *     surface now finds the fixture skill.
 *   - Sparse-paths override flows through to the underlying fetcher
 *     argv (clone -> sparse-checkout set -> checkout).
 *   - Idempotent re-fetch: re-invoking with the same spec cleans the
 *     existing cache dir before re-fetching (caller doesn't have to
 *     manually rm -rf).
 *
 * Why we use the injectable execFile seam instead of mocking the
 * git binary: vitest's `vi.mock` works on imports, but we want to
 * verify (a) the addGitSource helper plumbs the seam correctly, and
 * (b) the registry actually receives items after fetch. The recorder
 * runner does both in pure-JS.
 *
 * The runner can also simulate what git would have done (write
 * SKILL.md, mkdir-p the dest) so the post-fetch discovery surface has
 * real bytes to find.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecFileException } from "node:child_process";
import { SkillMarketplace, addGitSource } from "../../src/marketplace/registry.js";
import type { ExecFileFn } from "../../src/marketplace/marketplace-source-git.js";

interface CapturedCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}

interface RunnerStep {
  readonly exit: 0 | 1;
  readonly stderr?: string;
  /**
   * If provided, runs after the canned exit is decided. Lets the test
   * simulate side effects a real git would produce — e.g. writing a
   * SKILL.md inside the dest dir during clone. Receives the CapturedCall
   * for the current step so the side effect can read the dest path.
   */
  readonly sideEffect?: (call: CapturedCall) => void;
}

/**
 * Build a stub ExecFileFn that records every invocation and replays a
 * canned exit status from a fixed-size script. Mirrors the pattern in
 * tests/marketplace/marketplace-source-git.test.ts so the test surface
 * stays consistent across files.
 */
function makeRecorderRunner(script: readonly RunnerStep[]): {
  runner: ExecFileFn;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  let i = 0;
  const runner: ExecFileFn = (file, args, options, callback) => {
    const captured: CapturedCall = {
      file,
      args: [...args],
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    };
    calls.push(captured);
    const entry = script[i];
    i += 1;
    if (entry === undefined) {
      const err = new Error(
        `unexpected extra git call #${i}: ${args.join(" ")}`,
      ) as ExecFileException;
      queueMicrotask(() => callback(err, "", err.message));
      return;
    }
    queueMicrotask(() => {
      if (entry.sideEffect) {
        try {
          entry.sideEffect(captured);
        } catch (e) {
          const err = new Error(
            `side effect threw: ${e instanceof Error ? e.message : String(e)}`,
          ) as ExecFileException;
          callback(err, "", err.message);
          return;
        }
      }
      if (entry.exit === 0) {
        callback(null, "", "");
      } else {
        const err = new Error("git failed") as ExecFileException;
        callback(err, "", entry.stderr ?? "");
      }
    });
  };
  return { runner, calls };
}

// ── Parse-failure surfacing ─────────────────────────────────────────

describe("addGitSource — parse failures", () => {
  let cacheRoot: string;

  beforeEach(() => {
    cacheRoot = mkdtempSync(join(tmpdir(), "wotann-mkt-cache-"));
  });

  afterEach(() => {
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  it("returns {ok:false,error} for empty spec without throwing", async () => {
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "", { cacheDir: cacheRoot });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("must not be empty");
  });

  it("returns {ok:false,error} for missing slash without throwing", async () => {
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "no-slash-here", {
      cacheDir: cacheRoot,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("expected owner/repo");
  });

  it("returns {ok:false,error} for illegal characters", async () => {
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "own er/re po", {
      cacheDir: cacheRoot,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
  });

  it("does not invoke execFile when parse fails", async () => {
    const { runner, calls } = makeRecorderRunner([
      // Script is exhaustive — any call would explode the test.
    ]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "bad spec", {
      cacheDir: cacheRoot,
      execFile: runner,
    });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("does not append a search root when parse fails", async () => {
    const registry = new SkillMarketplace({ searchRoots: [] });
    const before = registry.getSearchRoots().length;
    await addGitSource(registry, "bogus", { cacheDir: cacheRoot });
    expect(registry.getSearchRoots()).toHaveLength(before);
  });
});

// ── Fetch-failure surfacing ─────────────────────────────────────────

describe("addGitSource — fetch failures", () => {
  let cacheRoot: string;

  beforeEach(() => {
    cacheRoot = mkdtempSync(join(tmpdir(), "wotann-mkt-cache-"));
  });

  afterEach(() => {
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  it("returns {ok:false,error} when git clone exits non-zero", async () => {
    const { runner, calls } = makeRecorderRunner([
      {
        exit: 1,
        stderr: "fatal: repository 'https://github.com/nope/x.git/' not found",
      },
    ]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "nope/x", {
      cacheDir: cacheRoot,
      execFile: runner,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("not found");
    expect(calls).toHaveLength(1);
  });

  it("does not append a search root when fetch fails", async () => {
    const { runner } = makeRecorderRunner([{ exit: 1, stderr: "boom" }]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const before = registry.getSearchRoots().length;
    const result = await addGitSource(registry, "owner/repo", {
      cacheDir: cacheRoot,
      execFile: runner,
    });
    expect(result.ok).toBe(false);
    expect(registry.getSearchRoots()).toHaveLength(before);
  });

  it("never throws even when the underlying runner errors hard", async () => {
    // Inject a runner that always reports a non-zero status with an
    // empty stderr — the fetcher's fallback path. addGitSource must
    // still resolve a {ok:false} envelope.
    const { runner } = makeRecorderRunner([{ exit: 1, stderr: "" }]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    await expect(
      addGitSource(registry, "owner/repo", {
        cacheDir: cacheRoot,
        execFile: runner,
      }),
    ).resolves.toMatchObject({ ok: false });
  });
});

// ── Happy path ──────────────────────────────────────────────────────

describe("addGitSource — happy path", () => {
  let cacheRoot: string;

  beforeEach(() => {
    cacheRoot = mkdtempSync(join(tmpdir(), "wotann-mkt-cache-"));
  });

  afterEach(() => {
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  it("registers the fetched dir as a search root on success", async () => {
    // Side effect: when git clone "succeeds", drop a real SKILL.md into
    // the dest dir so the post-fetch discovery surface has bytes to
    // find. This is what a real `git clone` would have done.
    const skillName = "stub-skill";
    const { runner, calls } = makeRecorderRunner([
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir = call.args[call.args.length - 1];
          if (destDir === undefined) throw new Error("missing dest dir in clone argv");
          const bundleDir = join(destDir, skillName);
          mkdirSync(bundleDir, { recursive: true });
          writeFileSync(
            join(bundleDir, "SKILL.md"),
            [
              "---",
              `name: ${skillName}`,
              "description: A stub skill from a stubbed git fetch.",
              "author: tester",
              "version: 1.2.3",
              "category: testing",
              "---",
              "",
              "# Stub Skill",
              "",
              "Body content.",
              "",
            ].join("\n"),
          );
        },
      },
    ]);

    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "stub-owner/stub-repo", {
      cacheDir: cacheRoot,
      execFile: runner,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const first = calls[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    // Argv shape matches the codex-parity clone command.
    expect(first.file).toBe("git");
    expect(first.args[0]).toBe("clone");
    expect(first.args).toContain("--depth");
    expect(first.args).toContain("--filter=blob:none");
    expect(first.args).toContain("--sparse");
    expect(first.args).toContain("https://github.com/stub-owner/stub-repo.git");

    // The registry now has the cache dir as a search root.
    const roots = registry.getSearchRoots();
    const expectedDir = join(cacheRoot, "stub-owner--stub-repo--HEAD");
    expect(roots).toContain(expectedDir);
    expect(existsSync(expectedDir)).toBe(true);

    // And `search` actually finds the fixture skill.
    const found = await registry.search("stub-skill");
    expect(found.length).toBeGreaterThan(0);
    const match = found.find((s) => s.name === skillName);
    expect(match).toBeDefined();
    expect(match?.version).toBe("1.2.3");
    expect(match?.author).toBe("tester");
  });

  it("forwards sparsePaths to the fetcher so 3 git calls are issued", async () => {
    const { runner, calls } = makeRecorderRunner([
      // clone
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir = call.args[call.args.length - 1];
          if (destDir === undefined) throw new Error("missing dest dir");
          mkdirSync(destDir, { recursive: true });
        },
      },
      // sparse-checkout set
      { exit: 0 },
      // checkout <ref>
      { exit: 0 },
    ]);

    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "owner/repo@v1.0.0", {
      cacheDir: cacheRoot,
      execFile: runner,
      sparsePaths: [".agents", "skills/security"],
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    const [clone, sparse, checkout] = calls;
    expect(clone).toBeDefined();
    expect(sparse).toBeDefined();
    expect(checkout).toBeDefined();
    if (clone === undefined || sparse === undefined || checkout === undefined) {
      return;
    }
    expect(clone.args).toContain("clone");
    expect(sparse.args).toEqual([
      "sparse-checkout",
      "set",
      ".agents",
      "skills/security",
    ]);
    expect(checkout.args).toEqual(["checkout", "v1.0.0"]);
  });

  it("uses the ref in the cache slug so different refs get different dirs", async () => {
    const { runner: r1 } = makeRecorderRunner([
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir = call.args[call.args.length - 1];
          if (destDir === undefined) throw new Error("missing dest dir");
          mkdirSync(destDir, { recursive: true });
        },
      },
      { exit: 0 },
    ]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const r = await addGitSource(registry, "o/r@v1", {
      cacheDir: cacheRoot,
      execFile: r1,
    });
    expect(r.ok).toBe(true);
    expect(registry.getSearchRoots()).toContain(join(cacheRoot, "o--r--v1"));
  });

  it("is idempotent — re-fetching the same spec replaces the stale dir", async () => {
    // First fetch creates the dir + drops a "stale" marker file.
    const { runner: first } = makeRecorderRunner([
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir = call.args[call.args.length - 1];
          if (destDir === undefined) throw new Error("missing dest dir");
          mkdirSync(destDir, { recursive: true });
          writeFileSync(join(destDir, "STALE"), "from first fetch");
        },
      },
    ]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const r1 = await addGitSource(registry, "o/r", {
      cacheDir: cacheRoot,
      execFile: first,
    });
    expect(r1.ok).toBe(true);
    const destDir = join(cacheRoot, "o--r--HEAD");
    expect(existsSync(join(destDir, "STALE"))).toBe(true);

    // Second fetch must remove the stale tree before re-creating.
    let staleSeenDuringSecondClone = true;
    const { runner: second } = makeRecorderRunner([
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir2 = call.args[call.args.length - 1];
          if (destDir2 === undefined) throw new Error("missing dest dir");
          // By the time clone runs the stale dir should have been wiped.
          staleSeenDuringSecondClone = existsSync(join(destDir2, "STALE"));
          mkdirSync(destDir2, { recursive: true });
          writeFileSync(join(destDir2, "FRESH"), "from second fetch");
        },
      },
    ]);
    const r2 = await addGitSource(registry, "o/r", {
      cacheDir: cacheRoot,
      execFile: second,
    });
    expect(r2.ok).toBe(true);
    expect(staleSeenDuringSecondClone).toBe(false);
    expect(existsSync(join(destDir, "FRESH"))).toBe(true);
    expect(existsSync(join(destDir, "STALE"))).toBe(false);
  });

  it("forwards a custom git binary path via opts.gh", async () => {
    const { runner, calls } = makeRecorderRunner([
      {
        exit: 0,
        sideEffect: (call) => {
          const destDir = call.args[call.args.length - 1];
          if (destDir === undefined) throw new Error("missing dest dir");
          mkdirSync(destDir, { recursive: true });
        },
      },
    ]);
    const registry = new SkillMarketplace({ searchRoots: [] });
    const result = await addGitSource(registry, "o/r", {
      cacheDir: cacheRoot,
      execFile: runner,
      gh: "/opt/git/bin/git",
    });
    expect(result.ok).toBe(true);
    const first = calls[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.file).toBe("/opt/git/bin/git");
  });
});

// ── Pre-existing SkillMarketplace API still works ───────────────────

describe("SkillMarketplace — existing API unchanged", () => {
  it("addSearchRoot is idempotent and visible via getSearchRoots", () => {
    const registry = new SkillMarketplace({ searchRoots: [] });
    expect(registry.getSearchRoots()).toHaveLength(0);
    expect(registry.addSearchRoot("/tmp/skills-a")).toBe(true);
    expect(registry.addSearchRoot("/tmp/skills-a")).toBe(false);
    expect(registry.addSearchRoot("/tmp/skills-b")).toBe(true);
    expect(registry.getSearchRoots()).toHaveLength(2);
  });

  it("constructor preserves explicit searchRoots", () => {
    const roots = ["/tmp/explicit-a", "/tmp/explicit-b"];
    const registry = new SkillMarketplace({ searchRoots: roots });
    expect(registry.getSearchRoots()).toEqual(roots);
  });
});

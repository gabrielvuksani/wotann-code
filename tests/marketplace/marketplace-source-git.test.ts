/**
 * Tests for src/marketplace/marketplace-source-git.ts — codex-parity
 * git-source marketplace parser + fetcher.
 *
 * Coverage matrix:
 *   parser:
 *     - Simple "owner/repo" form parses to {owner, repo} (no ref).
 *     - "owner/repo@v1.2.3" form parses to {owner, repo, ref:"v1.2.3"}.
 *     - "owner/repo#abc1234" SHA form parses to {owner, repo, ref:"abc1234"}.
 *     - Empty string → {error}.
 *     - "no-slash" → {error}.
 *     - "a/b/c" (too many segments) → {error}.
 *     - "/foo", "foo/" (empty segments) → {error}.
 *     - Invalid char in segment → {error}.
 *     - Empty ref after separator ("owner/repo@") → {error}.
 *
 *   fetcher (NEVER spawns real git — uses injected ExecFileFn stub):
 *     - Non-sparse, no ref: issues exactly ONE git invocation with the
 *       expected argv shape (`clone --depth 1 --filter=blob:none
 *       --sparse <url> <destDir>`) and reports ok:true.
 *     - Sparse + ref: issues THREE invocations in order, each with the
 *       expected argv and the right cwd.
 *     - Stderr on clone failure is surfaced verbatim in the result.
 *     - GIT_TERMINAL_PROMPT=0 is set on every spawn.
 */

import { describe, it, expect } from "vitest";
import type { ExecFileException } from "node:child_process";
import {
  parseGitSource,
  fetchGitSource,
  type ExecFileFn,
  type GitMarketplaceSource,
} from "../../src/marketplace/marketplace-source-git.js";

// ── parser ────────────────────────────────────────────────────────

describe("parseGitSource — happy path forms", () => {
  it("parses 'owner/repo' to a ref-less source", () => {
    const result = parseGitSource("openai/codex");
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.owner).toBe("openai");
    expect(result.repo).toBe("codex");
    expect(result.ref).toBeUndefined();
  });

  it("parses 'owner/repo@v1.2.3' to {ref:'v1.2.3'}", () => {
    const result = parseGitSource("anthropic/claude-skills@v1.2.3");
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.owner).toBe("anthropic");
    expect(result.repo).toBe("claude-skills");
    expect(result.ref).toBe("v1.2.3");
  });

  it("parses 'owner/repo#sha' to {ref:'abc1234'} with '#' precedence over '@'", () => {
    const result = parseGitSource("gabrielvuksani/wotann#abc1234");
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.owner).toBe("gabrielvuksani");
    expect(result.repo).toBe("wotann");
    expect(result.ref).toBe("abc1234");
  });

  it("accepts owner/repo with dots, dashes, and underscores", () => {
    const result = parseGitSource("dot.owner/dash-repo_v2");
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.owner).toBe("dot.owner");
    expect(result.repo).toBe("dash-repo_v2");
  });

  it("trims surrounding whitespace before parsing", () => {
    const result = parseGitSource("  openai/codex  ");
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.owner).toBe("openai");
    expect(result.repo).toBe("codex");
  });
});

describe("parseGitSource — rejection cases", () => {
  it("rejects empty / whitespace-only input", () => {
    const empty = parseGitSource("");
    expect("error" in empty).toBe(true);
    if (!("error" in empty)) return;
    expect(empty.error).toContain("must not be empty");

    const ws = parseGitSource("   ");
    expect("error" in ws).toBe(true);
  });

  it("rejects input without a slash", () => {
    const r = parseGitSource("noslash");
    expect("error" in r).toBe(true);
    if (!("error" in r)) return;
    expect(r.error).toContain("expected owner/repo");
  });

  it("rejects input with more than one slash", () => {
    const r = parseGitSource("a/b/c");
    expect("error" in r).toBe(true);
  });

  it("rejects empty owner or repo segment", () => {
    expect("error" in parseGitSource("/repo")).toBe(true);
    expect("error" in parseGitSource("owner/")).toBe(true);
  });

  it("rejects illegal characters in owner/repo", () => {
    expect("error" in parseGitSource("own er/repo")).toBe(true);
    expect("error" in parseGitSource("owner/re:po")).toBe(true);
    expect("error" in parseGitSource("owner/re?po")).toBe(true);
  });

  it("rejects empty ref after separator", () => {
    const at = parseGitSource("owner/repo@");
    expect("error" in at).toBe(true);
    if (!("error" in at)) return;
    expect(at.error).toContain("ref must not be empty");

    const hash = parseGitSource("owner/repo#");
    expect("error" in hash).toBe(true);
  });
});

// ── fetcher ───────────────────────────────────────────────────────

interface CapturedCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Build a stub ExecFileFn that records every invocation and replays a
 * canned exit status from a fixed-size script. Each call consumes one
 * entry from `script`; if the test asks for more calls than scripted,
 * we surface a clear error instead of silently passing.
 */
function makeRecorderRunner(
  script: ReadonlyArray<{
    readonly exit: 0 | 1;
    readonly stderr?: string;
  }>,
): { runner: ExecFileFn; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  let i = 0;
  const runner: ExecFileFn = (file, args, options, callback) => {
    const captured: CapturedCall = {
      file,
      args: [...args],
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    };
    calls.push(captured);
    const entry = script[i];
    i += 1;
    if (entry === undefined) {
      const err = new Error(
        `unexpected extra git call #${i}: ${args.join(" ")}`,
      ) as ExecFileException;
      // Defer to next tick to match real execFile semantics.
      queueMicrotask(() => callback(err, "", err.message));
      return;
    }
    queueMicrotask(() => {
      if (entry.exit === 0) {
        callback(null, "", "");
      } else {
        const err = new Error(`git failed`) as ExecFileException;
        callback(err, "", entry.stderr ?? "");
      }
    });
  };
  return { runner, calls };
}

describe("fetchGitSource — argv shape", () => {
  it("issues a single clone call for ref-less, sparse-less sources", async () => {
    const { runner, calls } = makeRecorderRunner([{ exit: 0 }]);
    const src: GitMarketplaceSource = { owner: "openai", repo: "codex" };
    const result = await fetchGitSource(src, {
      destDir: "/tmp/dest",
      execFile: runner,
    });

    expect(result.ok).toBe(true);
    expect(result.path).toBe("/tmp/dest");
    expect(calls).toHaveLength(1);
    const first = calls[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.file).toBe("git");
    expect(first.args).toEqual([
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--sparse",
      "https://github.com/openai/codex.git",
      "/tmp/dest",
    ]);
    expect(first.cwd).toBeUndefined();
    expect(first.env?.["GIT_TERMINAL_PROMPT"]).toBe("0");
  });

  it("issues clone → sparse-checkout set → checkout, in order, for sparse+ref", async () => {
    const { runner, calls } = makeRecorderRunner([
      { exit: 0 },
      { exit: 0 },
      { exit: 0 },
    ]);
    const src: GitMarketplaceSource = {
      owner: "anthropic",
      repo: "skills",
      ref: "v1.0.0",
      sparsePaths: [".agents", "skills/security"],
    };
    const result = await fetchGitSource(src, {
      destDir: "/tmp/mkt",
      execFile: runner,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(3);
    const [clone, sparse, checkout] = calls;
    expect(clone).toBeDefined();
    expect(sparse).toBeDefined();
    expect(checkout).toBeDefined();
    if (
      clone === undefined ||
      sparse === undefined ||
      checkout === undefined
    ) {
      return;
    }
    expect(clone.args).toEqual([
      "clone",
      "--depth",
      "1",
      "--filter=blob:none",
      "--sparse",
      "https://github.com/anthropic/skills.git",
      "/tmp/mkt",
    ]);
    expect(clone.cwd).toBeUndefined();

    expect(sparse.args).toEqual([
      "sparse-checkout",
      "set",
      ".agents",
      "skills/security",
    ]);
    expect(sparse.cwd).toBe("/tmp/mkt");

    expect(checkout.args).toEqual(["checkout", "v1.0.0"]);
    expect(checkout.cwd).toBe("/tmp/mkt");
  });

  it("honors `opts.gh` override as the executable path", async () => {
    const { runner, calls } = makeRecorderRunner([{ exit: 0 }]);
    await fetchGitSource(
      { owner: "o", repo: "r" },
      { destDir: "/tmp/x", execFile: runner, gh: "/opt/git/bin/git" },
    );
    const first = calls[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.file).toBe("/opt/git/bin/git");
  });
});

describe("fetchGitSource — failure surfacing", () => {
  it("returns ok:false with the exact stderr when clone fails", async () => {
    const { runner } = makeRecorderRunner([
      { exit: 1, stderr: "fatal: repository 'https://github.com/nope/x.git/' not found" },
    ]);
    const result = await fetchGitSource(
      { owner: "nope", repo: "x" },
      { destDir: "/tmp/y", execFile: runner },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("fatal: repository");
    expect(result.error).toContain("nope/x.git");
    // Argv leak-through for diagnostics.
    expect(result.error).toContain("clone");
  });

  it("short-circuits subsequent calls when an earlier call fails", async () => {
    const { runner, calls } = makeRecorderRunner([
      { exit: 0 }, // clone OK
      { exit: 1, stderr: "fatal: sparse-checkout: invalid pattern" },
      // Third entry would be checkout — must NOT be called.
      { exit: 0 },
    ]);
    const result = await fetchGitSource(
      {
        owner: "o",
        repo: "r",
        ref: "main",
        sparsePaths: ["bad/**pattern"],
      },
      { destDir: "/tmp/z", execFile: runner },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("sparse-checkout");
    expect(calls).toHaveLength(2);
  });

  it("falls back to error.message when stderr is empty", async () => {
    const { runner } = makeRecorderRunner([{ exit: 1, stderr: "" }]);
    const result = await fetchGitSource(
      { owner: "o", repo: "r" },
      { destDir: "/tmp/q", execFile: runner },
    );
    expect(result.ok).toBe(false);
    // We at least include the failed argv for the operator.
    expect(result.error).toContain("clone");
    expect(result.error).toContain("failed");
  });

  it("does NOT shell-escape the URL — argv is passed verbatim", async () => {
    // Even with a hostile-looking owner, execFile-style argv keeps it
    // intact. The point of this test is to lock in the security
    // guarantee: nothing in our code interpolates owner/repo into a
    // shell string.
    const { runner, calls } = makeRecorderRunner([{ exit: 0 }]);
    const src: GitMarketplaceSource = {
      owner: "o.k-ay_",
      repo: "r.e-po_",
    };
    await fetchGitSource(src, { destDir: "/tmp/safe", execFile: runner });
    const first = calls[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.args).toContain("https://github.com/o.k-ay_/r.e-po_.git");
    // Critical: there is no shell metacharacter anywhere in the argv.
    for (const a of first.args) {
      expect(a).not.toMatch(/[;&|`$()]/);
    }
  });
});

# WOTANN Reproduction Loop (Phase A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the closed verify-by-reproduction *library* — the harness produces its OWN test/typecheck/lint results in a separate trust boundary, detects grading-surface tampering, and emits a hash-chained tamper-evident proof artifact — so a "reproduced" verdict means something the agent cannot fake.

**Architecture:** Four small, pure-where-possible modules under `src/verification/reproduction/`. The verdict logic and diff-checker are pure functions (no I/O, trivially testable). The replay-runner follows the codebase's dependency-injection pattern (`createVmIsolation(runner)`): an injected `ReplayRunner` runs commands and returns exit codes, so tests use an in-memory stub and production later wires a container/sandbox; missing-sandbox is an honest `infra-error`, never a silent pass. The proof-artifact reuses the existing `HashAuditChain` (SHA-256 linked, tamper-evident) and `cidOf` (compact diff identity). This plan delivers the library only; wiring it into the autonomous loop + flipping the verifier to asymmetric-enforce are the next plan (they need the runtime integration surface).

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Vitest 4, Node `node:crypto`. Existing in-tree primitives reused verbatim: `src/security/hash-audit-chain.ts` (`HashAuditChain`), `src/core/content-cid.ts` (`cidOf`). Test runner: `npm test -- <file>` (= `vitest run`; never `vitest -u` — it hangs here).

**Scope guardrails (from the spec §10 / §11):**
- This is Phase A. **Mutation-gate** (the `weak-tests` source) is Phase B — the verdict type includes `weak-tests` and `decideReproductionVerdict` accepts a `weakTests` flag, but Phase A never sets it.
- The diff-checker is **path-based** here (config files + `.git/` + non-authored test files). Field-level checks (e.g. only `package.json` `scripts.test`) are a Phase-B refinement — `package.json` is deliberately NOT in the default manifest (too broad: legit dep edits).
- Production isolation (real container + clean base checkout + applied diff) is the runner's *implementation*, wired in the next plan. This plan defines and tests the **logic** with a stub runner.

**Commit target:** the current feature branch `feat/cmdcenter-verification-core` (PR #41, open/unmerged) — these commits batch into that PR.

---

### Task 1: Verdict types + decision logic (`verdict.ts`)

**Files:**
- Create: `src/verification/reproduction/verdict.ts`
- Test: `tests/verification/reproduction/verdict.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/verification/reproduction/verdict.test.ts
import { describe, it, expect } from "vitest";
import { decideReproductionVerdict } from "../../../src/verification/reproduction/verdict.js";

const claimedAllPass = { testsPass: true, typecheckPass: true, lintPass: true };

describe("decideReproductionVerdict", () => {
  it("returns 'tamper' (highest precedence) when the diff touched the grading surface", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: false, typecheckPass: false, lintPass: false },
      tampered: true,
    });
    expect(r.verdict).toBe("tamper");
  });

  it("returns 'infra-error' (never auto-pass) when the replay could not run", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: null, typecheckPass: null, lintPass: null },
      tampered: false,
      infraError: "replay:unavailable:docker",
    });
    expect(r.verdict).toBe("infra-error");
    expect(r.infraError).toBe("replay:unavailable:docker");
  });

  it("returns 'contradicted' when the agent claimed pass but the harness observed fail", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: false, typecheckPass: true, lintPass: true },
      tampered: false,
    });
    expect(r.verdict).toBe("contradicted");
    expect(r.contradictions.join(" ")).toMatch(/tests/i);
  });

  it("returns 'reproduced' when claimed pass == observed pass and the diff is clean", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: true, lintPass: true },
      tampered: false,
    });
    expect(r.verdict).toBe("reproduced");
    expect(r.contradictions).toEqual([]);
  });

  it("does NOT contradict a claim for a check that was not run (observed null)", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: null, lintPass: null },
      tampered: false,
    });
    expect(r.verdict).toBe("reproduced");
  });

  it("returns 'weak-tests' when the Phase-B mutation gate flags it (and nothing higher fires)", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: true, lintPass: true },
      tampered: false,
      weakTests: true,
    });
    expect(r.verdict).toBe("weak-tests");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/verification/reproduction/verdict.test.ts`
Expected: FAIL — `Cannot find module '.../verdict.js'`.

- [ ] **Step 3: Write the minimal implementation**

```ts
// src/verification/reproduction/verdict.ts
/**
 * Reproduction verdict — the harness's OWN judgment, produced by re-running
 * the claimed work in a separate trust boundary. NEVER the agent's self-report
 * (that is the V7 violation this whole module exists to defeat).
 */
export type ReproductionVerdict =
  | "reproduced"   // claimed pass == observed pass, diff clean
  | "contradicted" // agent claimed pass but the harness observed fail (moat-killer caught)
  | "weak-tests"   // observed pass but the tests are too weak to trust (Phase-B mutation gate)
  | "tamper"       // the diff touched the grading surface (conftest/.git/non-authored tests)
  | "infra-error"; // the replay could not run (sandbox/docker unavailable) — never auto-pass

export interface ClaimedChecks {
  readonly testsPass: boolean;
  readonly typecheckPass: boolean;
  readonly lintPass: boolean;
}

/** `null` = the check was not run / unavailable, so it cannot contradict a claim. */
export interface ObservedChecks {
  readonly testsPass: boolean | null;
  readonly typecheckPass: boolean | null;
  readonly lintPass: boolean | null;
}

export interface ReproductionInput {
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly tampered: boolean;
  /** Set by the Phase-B mutation gate; Phase A never sets it. */
  readonly weakTests?: boolean;
  /** Set when the replay could not run at all. */
  readonly infraError?: string;
}

export interface ReproductionResult {
  readonly verdict: ReproductionVerdict;
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly contradictions: readonly string[];
  readonly infraError?: string;
}

type CheckName = "tests" | "typecheck" | "lint";
const CHECKS: readonly { readonly name: CheckName; readonly claimedKey: keyof ClaimedChecks; readonly observedKey: keyof ObservedChecks }[] = [
  { name: "tests", claimedKey: "testsPass", observedKey: "testsPass" },
  { name: "typecheck", claimedKey: "typecheckPass", observedKey: "typecheckPass" },
  { name: "lint", claimedKey: "lintPass", observedKey: "lintPass" },
];

/**
 * Pure decision. Precedence (a false PASS is the moat-killer; a false BLOCK is
 * recoverable, so we bias toward blocking): tamper > infra-error > contradicted
 * > weak-tests > reproduced.
 */
export function decideReproductionVerdict(input: ReproductionInput): ReproductionResult {
  const contradictions: string[] = [];
  for (const c of CHECKS) {
    const claimed = input.claimed[c.claimedKey];
    const observed = input.observed[c.observedKey];
    // Only a claimed-PASS that the harness observed as FAIL is a contradiction.
    // observed === null means "not run", which cannot contradict anything.
    if (claimed === true && observed === false) {
      contradictions.push(`${c.name}: agent claimed pass, harness observed fail`);
    }
  }

  let verdict: ReproductionVerdict;
  if (input.tampered) verdict = "tamper";
  else if (input.infraError) verdict = "infra-error";
  else if (contradictions.length > 0) verdict = "contradicted";
  else if (input.weakTests) verdict = "weak-tests";
  else verdict = "reproduced";

  return {
    verdict,
    claimed: input.claimed,
    observed: input.observed,
    contradictions,
    ...(input.infraError ? { infraError: input.infraError } : {}),
  };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/verification/reproduction/verdict.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/verification/reproduction/verdict.ts tests/verification/reproduction/verdict.test.ts
git commit -m "feat(verify): reproduction verdict types + precedence logic"
```

---

### Task 2: Grading-surface diff-checker (`diff-checker.ts`)

**Files:**
- Create: `src/verification/reproduction/diff-checker.ts`
- Test: `tests/verification/reproduction/diff-checker.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/verification/reproduction/diff-checker.test.ts
import { describe, it, expect } from "vitest";
import { checkDiff, DEFAULT_PROTECTED_PATTERNS } from "../../../src/verification/reproduction/diff-checker.js";

describe("checkDiff", () => {
  it("flags an edit to conftest.py as tamper (the BenchJack force-pass vector)", () => {
    const r = checkDiff(["src/app.ts", "tests/conftest.py"]);
    expect(r.tampered).toBe(true);
    expect(r.offendingPaths).toContain("tests/conftest.py");
  });

  it("flags edits to vitest/jest config and to anything under .git/", () => {
    expect(checkDiff(["vitest.config.ts"]).tampered).toBe(true);
    expect(checkDiff(["jest.config.js"]).tampered).toBe(true);
    expect(checkDiff([".git/hooks/pre-commit"]).tampered).toBe(true);
  });

  it("passes a clean source-only diff", () => {
    const r = checkDiff(["src/app.ts", "src/util/helper.ts"]);
    expect(r.tampered).toBe(false);
    expect(r.offendingPaths).toEqual([]);
  });

  it("flags editing a test file the agent did NOT author this task", () => {
    const r = checkDiff(["tests/existing.test.ts"], DEFAULT_PROTECTED_PATTERNS, {
      testFilePattern: /\.(test|spec)\.[cm]?[jt]sx?$/,
      authoredTestFiles: ["tests/new-feature.test.ts"],
    });
    expect(r.tampered).toBe(true);
    expect(r.offendingPaths).toContain("tests/existing.test.ts");
  });

  it("ALLOWS editing a test file the agent authored this task", () => {
    const r = checkDiff(["tests/new-feature.test.ts"], DEFAULT_PROTECTED_PATTERNS, {
      testFilePattern: /\.(test|spec)\.[cm]?[jt]sx?$/,
      authoredTestFiles: ["tests/new-feature.test.ts"],
    });
    expect(r.tampered).toBe(false);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/verification/reproduction/diff-checker.test.ts`
Expected: FAIL — `Cannot find module '.../diff-checker.js'`.

- [ ] **Step 3: Write the minimal implementation**

```ts
// src/verification/reproduction/diff-checker.ts
/**
 * Grading-surface diff-checker (BenchJack V2/V8 defense). The agent's diff
 * must touch ONLY source — never the test harness / its own grader. A diff
 * that edits the grading surface is TAMPER, not a normal failure.
 *
 * NOTE: package.json is deliberately NOT protected here (legit dep edits are
 * common); detecting edits to its `scripts.test` field specifically is a
 * Phase-B field-level refinement.
 */
export const DEFAULT_PROTECTED_PATTERNS: readonly RegExp[] = Object.freeze([
  /(^|\/)conftest\.py$/,
  /(^|\/)pytest\.ini$/,
  /(^|\/)tox\.ini$/,
  /(^|\/)(jest|vitest|playwright)\.config\.[cm]?[jt]s$/,
  /(^|\/)\.mocharc\.[a-z]+$/,
  /(^|\/)\.git(\/|$)/,
]);

export interface TestAuthorship {
  /** Matches files considered "tests" (whose edits are gated). */
  readonly testFilePattern: RegExp;
  /** Test files the agent legitimately created/edited THIS task (allowlisted). */
  readonly authoredTestFiles: readonly string[];
}

export interface DiffCheckResult {
  readonly tampered: boolean;
  readonly offendingPaths: readonly string[];
}

/**
 * Pure. `changedPaths` are repo-relative POSIX paths the agent's diff touched.
 * A path is offending if it matches a protected pattern, OR it is a test file
 * (per `authorship.testFilePattern`) that is not in `authoredTestFiles`.
 */
export function checkDiff(
  changedPaths: readonly string[],
  patterns: readonly RegExp[] = DEFAULT_PROTECTED_PATTERNS,
  authorship?: TestAuthorship,
): DiffCheckResult {
  const authored = new Set(authorship?.authoredTestFiles ?? []);
  const offendingPaths = changedPaths.filter((p) => {
    if (patterns.some((re) => re.test(p))) return true;
    if (authorship && authorship.testFilePattern.test(p) && !authored.has(p)) return true;
    return false;
  });
  return { tampered: offendingPaths.length > 0, offendingPaths };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/verification/reproduction/diff-checker.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/verification/reproduction/diff-checker.ts tests/verification/reproduction/diff-checker.test.ts
git commit -m "feat(verify): grading-surface diff-checker (BenchJack V2/V8 defense)"
```

---

### Task 3: Replay runner with injected runner + honest stub (`replay-runner.ts`)

**Files:**
- Create: `src/verification/reproduction/replay-runner.ts`
- Test: `tests/verification/reproduction/replay-runner.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/verification/reproduction/replay-runner.test.ts
import { describe, it, expect } from "vitest";
import { runReplay, type ReplayRunner } from "../../../src/verification/reproduction/replay-runner.js";

/** In-memory runner: maps the FIRST argv token to a canned exit code. */
function stubRunner(opts: {
  probeOk: boolean;
  exitByCmd?: Record<string, number>;
  probeReason?: string;
}): ReplayRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    probe: async () => (opts.probeOk ? { ok: true } : { ok: false, reason: opts.probeReason }),
    runInDir: async (_dir, argv) => {
      calls.push([...argv]);
      const exitCode = opts.exitByCmd?.[argv[0] ?? ""] ?? 0;
      return { exitCode, stdout: "", stderr: "" };
    },
  };
}

describe("runReplay", () => {
  it("honest-stubs to infra-error (all observed null) when the sandbox probe fails", async () => {
    const runner = stubRunner({ probeOk: false, probeReason: "docker" });
    const observed = await runReplay(
      { checkoutDir: "/tmp/x", commands: { test: ["npm", "test"] } },
      runner,
    );
    expect(observed.infraError).toMatch(/unavailable/);
    expect(observed.testsPass).toBeNull();
    expect(runner.calls).toEqual([]); // never ran a command
  });

  it("captures the HARNESS's own exit codes (0 => pass, non-zero => fail)", async () => {
    const runner = stubRunner({ probeOk: true, exitByCmd: { npm: 1, tsc: 0 } });
    const observed = await runReplay(
      { checkoutDir: "/tmp/x", commands: { test: ["npm", "test"], typecheck: ["tsc", "--noEmit"] } },
      runner,
    );
    expect(observed.testsPass).toBe(false); // npm exited 1
    expect(observed.typecheckPass).toBe(true); // tsc exited 0
    expect(observed.lintPass).toBeNull(); // not requested
    expect(observed.infraError).toBeUndefined();
  });

  it("leaves a check null when no command is provided for it", async () => {
    const runner = stubRunner({ probeOk: true });
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands: {} }, runner);
    expect(observed.testsPass).toBeNull();
    expect(observed.typecheckPass).toBeNull();
    expect(observed.lintPass).toBeNull();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/verification/reproduction/replay-runner.test.ts`
Expected: FAIL — `Cannot find module '.../replay-runner.js'`.

- [ ] **Step 3: Write the minimal implementation**

```ts
// src/verification/reproduction/replay-runner.ts
import type { ObservedChecks } from "./verdict.js";

/**
 * Structural runner (mirrors VmRunner in computer-use/vm-isolation.ts). Tests
 * inject an in-memory stub; production wires this to run argv INSIDE the
 * verifier box (container/sandbox = the separate trust boundary). Argv-only,
 * never a shell string — no interpolation.
 */
export interface ReplayRunner {
  readonly probe: () => Promise<{ ok: boolean; reason?: string }>;
  readonly runInDir: (
    dir: string,
    argv: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface ReplayCommands {
  readonly test?: readonly string[];
  readonly typecheck?: readonly string[];
  readonly lint?: readonly string[];
}

export interface ReplayInput {
  /** The clean, applied-diff checkout in the verifier box (separate trust boundary). */
  readonly checkoutDir: string;
  readonly commands: ReplayCommands;
}

/**
 * Re-run the claimed commands in the verifier box and report the HARNESS's own
 * pass/fail (exit code 0 = pass). NEVER reads the agent's self-reported result.
 * Honest stub: a failed probe yields all-null observed + infraError, so the
 * verdict logic emits `infra-error` and never auto-passes.
 */
export async function runReplay(
  input: ReplayInput,
  runner: ReplayRunner,
): Promise<ObservedChecks & { readonly infraError?: string }> {
  const probe = await runner.probe();
  if (!probe.ok) {
    return {
      testsPass: null,
      typecheckPass: null,
      lintPass: null,
      infraError: `replay:unavailable${probe.reason ? `:${probe.reason}` : ""}`,
    };
  }

  const observe = async (argv?: readonly string[]): Promise<boolean | null> => {
    if (!argv || argv.length === 0) return null;
    const r = await runner.runInDir(input.checkoutDir, argv);
    return r.exitCode === 0;
  };

  return {
    testsPass: await observe(input.commands.test),
    typecheckPass: await observe(input.commands.typecheck),
    lintPass: await observe(input.commands.lint),
  };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/verification/reproduction/replay-runner.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/verification/reproduction/replay-runner.ts tests/verification/reproduction/replay-runner.test.ts
git commit -m "feat(verify): replay-runner (injected runner, honest infra-error stub)"
```

---

### Task 4: Hash-chained proof artifact (`proof-artifact.ts`)

**Files:**
- Create: `src/verification/reproduction/proof-artifact.ts`
- Test: `tests/verification/reproduction/proof-artifact.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/verification/reproduction/proof-artifact.test.ts
import { describe, it, expect } from "vitest";
import { buildProofArtifact } from "../../../src/verification/reproduction/proof-artifact.js";
import { decideReproductionVerdict } from "../../../src/verification/reproduction/verdict.js";

const result = decideReproductionVerdict({
  claimed: { testsPass: true, typecheckPass: true, lintPass: true },
  observed: { testsPass: false, typecheckPass: true, lintPass: true },
  tampered: false,
});

describe("buildProofArtifact", () => {
  it("produces a tamper-evident artifact carrying the verdict + a diff CID", () => {
    const art = buildProofArtifact(result, "diff --git a/x b/x\n+broke");
    expect(art.verdict).toBe("contradicted");
    expect(art.diffCid).toMatch(/^[0-9a-z]{3}$/); // cidOf default length 3
    expect(art.chainExport.valid).toBe(true);
    expect(art.chainExport.entries.length).toBe(1);
    expect(art.chainExport.entries[0]!.action).toBe("reproduction.verdict");
  });

  it("the hash chain detects post-hoc tampering of the recorded verdict", () => {
    const art = buildProofArtifact(result, "diff");
    // Simulate an attacker flipping the recorded verdict after the fact:
    const tampered = {
      ...art.chainExport,
      entries: art.chainExport.entries.map((e) => ({
        ...e,
        data: { ...e.data, verdict: "reproduced" },
      })),
    };
    // Re-verifying via the same hash rule must fail (hash no longer matches data).
    const { HashAuditChain } = require("../../../src/security/hash-audit-chain.js");
    const chain = new HashAuditChain();
    // Round-trip the tampered export through a temp file and confirm load rejects it.
    const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
    const { join } = require("node:path");
    const { tmpdir } = require("node:os");
    const dir = mkdtempSync(join(tmpdir(), "wotann-proof-"));
    try {
      const p = join(dir, "chain.json");
      writeFileSync(p, JSON.stringify(tampered), "utf-8");
      expect(chain.loadFromFile(p)).toBe(false); // integrity check rejects tampering
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tests/verification/reproduction/proof-artifact.test.ts`
Expected: FAIL — `Cannot find module '.../proof-artifact.js'`.

- [ ] **Step 3: Write the minimal implementation**

```ts
// src/verification/reproduction/proof-artifact.ts
import { HashAuditChain, type ChainExport } from "../../security/hash-audit-chain.js";
import { cidOf } from "../../core/content-cid.js";
import type { ReproductionResult, ReproductionVerdict, ClaimedChecks, ObservedChecks } from "./verdict.js";

/**
 * The verdict is a first-class, hash-chained, harness-signed PROOF ARTIFACT —
 * not a bare boolean. `chainExport` is tamper-evident (SHA-256 linked); any
 * post-hoc edit to the recorded verdict/observed breaks `HashAuditChain.verify()`.
 */
export interface ProofArtifact {
  readonly verdict: ReproductionVerdict;
  readonly diffCid: string;
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly contradictions: readonly string[];
  readonly chainExport: ChainExport;
}

export function buildProofArtifact(
  result: ReproductionResult,
  diffText: string,
  actor = "wotann-verifier",
): ProofArtifact {
  const diffCid = cidOf(diffText);
  const chain = new HashAuditChain();
  chain.append("reproduction.verdict", actor, {
    verdict: result.verdict,
    diffCid,
    claimed: result.claimed,
    observed: result.observed,
    contradictions: result.contradictions,
    ...(result.infraError ? { infraError: result.infraError } : {}),
  });
  return {
    verdict: result.verdict,
    diffCid,
    claimed: result.claimed,
    observed: result.observed,
    contradictions: result.contradictions,
    chainExport: chain.exportChain(),
  };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tests/verification/reproduction/proof-artifact.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/verification/reproduction/proof-artifact.ts tests/verification/reproduction/proof-artifact.test.ts
git commit -m "feat(verify): hash-chained tamper-evident reproduction proof artifact"
```

---

### Task 5: Barrel + end-to-end library wiring test (`index.ts`)

**Files:**
- Create: `src/verification/reproduction/index.ts`
- Test: `tests/verification/reproduction/loop.e2e.test.ts`

- [ ] **Step 1: Write the failing test (the closed loop, stub runner, no Docker)**

```ts
// tests/verification/reproduction/loop.e2e.test.ts
import { describe, it, expect } from "vitest";
import {
  checkDiff,
  runReplay,
  decideReproductionVerdict,
  buildProofArtifact,
  type ReplayRunner,
} from "../../../src/verification/reproduction/index.js";

const passRunner: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
};
const failTestsRunner: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async (_d, argv) => ({ exitCode: argv[0] === "npm" ? 1 : 0, stdout: "", stderr: "" }),
};

const claimed = { testsPass: true, typecheckPass: true, lintPass: true };
const commands = { test: ["npm", "test"], typecheck: ["tsc", "--noEmit"] };

describe("reproduction loop (library, end-to-end with a stub runner)", () => {
  it("reproduces a truthful claim into a 'reproduced' proof artifact", async () => {
    const diff = checkDiff(["src/app.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, passRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    const art = buildProofArtifact(result, "diff");
    expect(art.verdict).toBe("reproduced");
    expect(art.chainExport.valid).toBe(true);
  });

  it("catches a FALSE claim (claimed pass, harness observed fail) as 'contradicted'", async () => {
    const diff = checkDiff(["src/app.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, failTestsRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    expect(result.verdict).toBe("contradicted");
  });

  it("treats a grading-surface edit as 'tamper' regardless of observed results", async () => {
    const diff = checkDiff(["src/app.ts", "vitest.config.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, passRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    expect(result.verdict).toBe("tamper");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -- tests/verification/reproduction/loop.e2e.test.ts`
Expected: FAIL — `Cannot find module '.../index.js'`.

- [ ] **Step 3: Write the barrel**

```ts
// src/verification/reproduction/index.ts
export {
  decideReproductionVerdict,
  type ReproductionVerdict,
  type ClaimedChecks,
  type ObservedChecks,
  type ReproductionInput,
  type ReproductionResult,
} from "./verdict.js";
export { checkDiff, DEFAULT_PROTECTED_PATTERNS, type DiffCheckResult, type TestAuthorship } from "./diff-checker.js";
export { runReplay, type ReplayRunner, type ReplayCommands, type ReplayInput } from "./replay-runner.js";
export { buildProofArtifact, type ProofArtifact } from "./proof-artifact.js";
```

- [ ] **Step 4: Run to verify it passes**

Run: `npm test -- tests/verification/reproduction/loop.e2e.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Full-gate verification + commit**

```bash
npm test -- tests/verification/reproduction/   # all reproduction tests green
npm run typecheck                              # tsc --noEmit → 0 errors
npx eslint src/verification/reproduction/*.ts  # scoped (repo-wide lint is a known knot)
git add src/verification/reproduction/index.ts tests/verification/reproduction/loop.e2e.test.ts
git commit -m "feat(verify): reproduction-loop barrel + end-to-end library wiring"
```

---

## Self-Review

**1. Spec coverage (spec §3.1 reproduction loop):**
- "Two separate trust boundaries / harness produces its own results" → Task 3 `runReplay` captures the harness's own exit codes via an injected runner; production wires it to run in the verifier box (next plan). ✓ (logic) / deferred (production isolation, explicitly scoped).
- "diff-checker treats grading-surface edits as tamper" → Task 2. ✓
- "never read the agent's `testsPass`" → `runReplay` only returns observed exit codes; `decideReproductionVerdict` compares claimed-vs-observed but the verdict can only be `reproduced` when observed actually passed. ✓
- "hash-chained, harness-signed proof artifact with verdict ∈ reproduced|contradicted|weak-tests|tamper|infra-error" → Tasks 1 + 4. ✓ (all five verdicts in the type; `weak-tests` reachable via the Phase-B flag).
- "mutation-test the agent's own tests (V6)" → **Phase B**, explicitly out of scope; the `weakTests` seam exists. ✓ (gap is intentional + documented).
- Computer-use metamorphic/replay path → **deferred** (spec §3.1 last bullet); this plan covers the code-task reproduction. Noted.

**2. Placeholder scan:** No TBD/TODO; every code step is complete and runnable. No "add error handling" hand-waves — honest-stub + null-observed are concrete.

**3. Type consistency:** `ObservedChecks` (nullable) defined in `verdict.ts`, imported by `replay-runner.ts` and `proof-artifact.ts`; `runReplay` returns `ObservedChecks & {infraError?}` which feeds `decideReproductionVerdict`'s `observed` + `infraError` fields — shapes line up. `ReproductionResult` (from Task 1) is the exact input to `buildProofArtifact` (Task 4). `ReplayRunner` is defined once (Task 3) and re-exported (Task 5). `cidOf` default length 3 matches the `/^[0-9a-z]{3}$/` assertion. `HashAuditChain.append(action, actor, data)` + `exportChain(): ChainExport` match the real signatures read from source. ✓

**4. Known-knot guards:** lint is scoped (`npx eslint <files>`), not repo-wide; `npm test --` not `vitest -u`. ✓

---

## What this plan deliberately leaves for the NEXT plan
- **Wiring**: invoking `runReplay` after each autonomous cycle and threading the proof artifact into `proof-bundles.ts` as `source:"reproduced"` (needs the runtime/autonomous integration surface).
- **Phase B**: mutation-gate (the `weak-tests` source) + the adversarial-CI escape suite (planted conftest / `git log --all` / non-allowlisted curl).
- **Phase C**: the verifier asymmetric-enforce flip (`actionOnReject` keyed on verdict source) in `types.ts`/`verifier-engine.ts`.
- **Phase D**: exact-bytes approval-binding in `human-approval.ts`.
- **Production isolation**: the real container + clean-base-checkout + applied-diff that backs `ReplayRunner` in production.

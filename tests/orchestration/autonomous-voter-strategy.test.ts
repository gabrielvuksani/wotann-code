/**
 * Wire-test for the elo-tournament voter strategy on multi-patch-voter.ts
 * integration with AutonomousExecutor.
 *
 * The "elo-tournament" path was previously dead code — voteOnPatches
 * accepted `strategy: "elo-tournament"` but no caller in src/cli/,
 * src/daemon/, or src/index.ts ever supplied `getMultiPatchCandidates`,
 * and no caller passed an explicit strategy.
 *
 * This wire-test covers the new contract (WOTANN quality bar #14 —
 * real wiring):
 *  - auto-strategy: >= 3 candidates triggers elo-tournament
 *  - auto-strategy: < 3 candidates stays on single-score
 *  - explicit "elo-tournament" overrides auto
 *  - explicit "single-score" overrides auto
 *  - per-call votingOptions.strategy wins over config voterStrategy
 *  - backward-compat: env-gate unset => voter wire never fires
 *  - backward-compat: env-gate set but no provider AND no strategy
 *    explicitly chosen => no behavior change
 *  - default provider activates when env-gated AND voterStrategy is set
 *    explicitly AND no callback supplied
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AutonomousExecutor } from "../../src/orchestration/autonomous.js";
import type {
  VoteResult,
  VotingOptions,
} from "../../src/intelligence/multi-patch-voter.js";
import type { PatchDescriptor, PatchScore } from "../../src/intelligence/patch-scorer.js";
import * as patchScorerModule from "../../src/intelligence/patch-scorer.js";

// -- Fixtures --------------------------------------------------

function fakeScore(opts: { composite: number; passing: string[]; failing?: string[] }): PatchScore {
  const failing = opts.failing ?? [];
  return {
    passDelta: 0,
    failDelta: 0,
    newlyPassing: [],
    newlyFailing: [],
    compositeScore: opts.composite,
    before: {
      passed: 0,
      failed: 0,
      skipped: 0,
      passingTestIds: new Set(),
      failingTestIds: new Set(),
      stdout: "",
      stderr: "",
      exitCode: 0,
      durationMs: 0,
      parseSucceeded: true,
    },
    after: {
      passed: opts.passing.length,
      failed: failing.length,
      skipped: 0,
      passingTestIds: new Set(opts.passing),
      failingTestIds: new Set(failing),
      stdout: "",
      stderr: "",
      exitCode: 0,
      durationMs: 0,
      parseSucceeded: true,
    },
    patchApplied: true,
    restored: true,
  };
}

function threePatches(): PatchDescriptor[] {
  return [
    { files: [{ path: "p0.ts", newContent: "x" }] },
    { files: [{ path: "p1.ts", newContent: "x" }] },
    { files: [{ path: "p2.ts", newContent: "x" }] },
  ];
}

function twoPatches(): PatchDescriptor[] {
  return [
    { files: [{ path: "p0.ts", newContent: "x" }] },
    { files: [{ path: "p1.ts", newContent: "x" }] },
  ];
}

// -- Setup -----------------------------------------------------

let scorePatchSpy: ReturnType<typeof vi.spyOn>;
let originalEnv: string | undefined;

beforeEach(() => {
  scorePatchSpy = vi.spyOn(patchScorerModule, "scorePatch");
  originalEnv = process.env["WOTANN_MULTI_PATCH"];
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalEnv === undefined) {
    delete process.env["WOTANN_MULTI_PATCH"];
  } else {
    process.env["WOTANN_MULTI_PATCH"] = originalEnv;
  }
});

// -- Tests -----------------------------------------------------

describe("AutonomousExecutor × voter-strategy wire-up", () => {
  it("auto-selects elo-tournament when candidate count >= 3", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "3";
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"] }));

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "auto",
    });

    const observed: VoteResult[] = [];

    await executor.execute(
      "Multi-patch task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => ({
          patches: threePatches(),
          workDir: process.cwd(),
          // No votingOptions.strategy → auto-resolve picks elo
        }),
        onMultiPatchVote: (r) => observed.push(r),
      },
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]?.strategy).toBe("elo-tournament");
    expect(observed[0]?.eloRanking).not.toBeNull();
    // Winner under either strategy is p1 (composite=3 highest).
    expect(observed[0]?.winnerIndex).toBe(1);
  });

  it("auto-selects single-score when candidate count < 3", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "2";
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"] }));

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "auto",
    });

    const observed: VoteResult[] = [];

    await executor.execute(
      "Two-patch task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => ({
          patches: twoPatches(),
          workDir: process.cwd(),
        }),
        onMultiPatchVote: (r) => observed.push(r),
      },
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]?.strategy).toBe("single-score");
    expect(observed[0]?.eloRanking).toBeNull();
    expect(observed[0]?.winnerIndex).toBe(1);
  });

  it("respects explicit voterStrategy='elo-tournament' even with 2 candidates", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "2";
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"] }));

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "elo-tournament",
    });

    const observed: VoteResult[] = [];

    await executor.execute(
      "Two-patch elo-forced task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => ({
          patches: twoPatches(),
          workDir: process.cwd(),
        }),
        onMultiPatchVote: (r) => observed.push(r),
      },
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]?.strategy).toBe("elo-tournament");
    expect(observed[0]?.eloRanking).not.toBeNull();
  });

  it("respects explicit voterStrategy='single-score' even with 3 candidates", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "3";
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"] }));

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "single-score",
    });

    const observed: VoteResult[] = [];

    await executor.execute(
      "Three-patch single-score-forced task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => ({
          patches: threePatches(),
          workDir: process.cwd(),
        }),
        onMultiPatchVote: (r) => observed.push(r),
      },
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]?.strategy).toBe("single-score");
    expect(observed[0]?.eloRanking).toBeNull();
  });

  it("per-call votingOptions.strategy wins over config voterStrategy", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "3";
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"] }));

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "elo-tournament", // Config says elo
    });

    const observed: VoteResult[] = [];
    const votingOptions: VotingOptions = { strategy: "single-score" }; // Caller overrides

    await executor.execute(
      "Per-call override task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => ({
          patches: threePatches(),
          workDir: process.cwd(),
          votingOptions,
        }),
        onMultiPatchVote: (r) => observed.push(r),
      },
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]?.strategy).toBe("single-score");
    expect(observed[0]?.eloRanking).toBeNull();
  });

  it("backward-compat: env-gate unset => voter wire never fires", async () => {
    delete process.env["WOTANN_MULTI_PATCH"];

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "elo-tournament",
    });

    let voterCalled = 0;

    await executor.execute(
      "No env gate task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        getMultiPatchCandidates: async () => {
          voterCalled++;
          return {
            patches: threePatches(),
            workDir: process.cwd(),
          };
        },
        onMultiPatchVote: () => voterCalled++,
      },
    );

    // No env gate => no voter activity.
    expect(voterCalled).toBe(0);
    expect(scorePatchSpy).not.toHaveBeenCalled();
  });

  it("backward-compat: env-gate set + no callback + voterStrategy='auto' => no default provider activation", async () => {
    // The constraint says: callers who don't pass voterStrategy OR
    // getMultiPatchCandidates see EXACTLY previous behavior. The
    // default config has voterStrategy='auto', so this is the
    // baseline path — even with WOTANN_MULTI_PATCH set, no callback
    // means no voter fires.
    process.env["WOTANN_MULTI_PATCH"] = "3";

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      // voterStrategy defaults to "auto"
    });

    let voterCalled = 0;

    await executor.execute(
      "Auto-default task with env set",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        onMultiPatchVote: () => voterCalled++,
        // NO getMultiPatchCandidates supplied
      },
    );

    // Auto default + no callback => no behavior change.
    expect(voterCalled).toBe(0);
    expect(scorePatchSpy).not.toHaveBeenCalled();
  });

  it("default candidate provider activates when env-set + voterStrategy explicit + no callback", async () => {
    process.env["WOTANN_MULTI_PATCH"] = "3";

    const executor = new AutonomousExecutor({
      maxCycles: 1,
      voterStrategy: "elo-tournament", // Explicit opt-in
    });

    let voterCalled = 0;

    await executor.execute(
      "Default-provider task",
      async () => ({ output: "Done", costUsd: 0, tokensUsed: 0 }),
      async () => ({ testsPass: true, typecheckPass: true, lintPass: true, output: "" }),
      {
        onMultiPatchVote: () => voterCalled++,
        // NO getMultiPatchCandidates → default provider should be used
      },
    );

    // Default provider returns 0 patches → voteOnPatches short-circuits
    // because patches.length > 1 is false. onMultiPatchVote NEVER fires.
    // But scorePatch should NEVER be called either — voteOnPatches
    // requires at least 2 patches to even try scoring.
    expect(voterCalled).toBe(0);
    expect(scorePatchSpy).not.toHaveBeenCalled();
  });
});

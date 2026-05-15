import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { voteOnPatches, summariseVote } from "../../src/intelligence/multi-patch-voter.js";
import type { PatchDescriptor } from "../../src/intelligence/patch-scorer.js";
import * as patchScorerModule from "../../src/intelligence/patch-scorer.js";
import type { PatchScore } from "../../src/intelligence/patch-scorer.js";

function fakeScore(overrides: Partial<PatchScore> & {
  composite: number;
  passing: string[];
  failing: string[];
  newlyPassing?: string[];
  newlyFailing?: string[];
}): PatchScore {
  const { composite, passing, failing, newlyPassing = [], newlyFailing = [], ...rest } = overrides;
  return {
    passDelta: 0,
    failDelta: 0,
    newlyPassing,
    newlyFailing,
    compositeScore: composite,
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
      passed: passing.length,
      failed: failing.length,
      skipped: 0,
      passingTestIds: new Set(passing),
      failingTestIds: new Set(failing),
      stdout: "",
      stderr: "",
      exitCode: 0,
      durationMs: 0,
      parseSucceeded: true,
    },
    patchApplied: true,
    restored: true,
    ...rest,
  };
}

describe("voteOnPatches", () => {
  let scorePatchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    scorePatchSpy = vi.spyOn(patchScorerModule, "scorePatch");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const defaultOpts = {
    workDir: process.cwd(),
    testCommand: ["node", "-e", "0"],
    useShadowGit: false,
  };

  it("returns abstain on empty patch list", async () => {
    const result = await voteOnPatches([], defaultOpts);
    expect(result.abstained).toBe(true);
    expect(result.winnerIndex).toBeNull();
  });

  it("picks highest composite score", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"], failing: [] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "p1.ts", newContent: "x" }] },
      { files: [{ path: "p2.ts", newContent: "x" }] },
      { files: [{ path: "p3.ts", newContent: "x" }] },
    ];

    const result = await voteOnPatches(patches, defaultOpts);
    expect(result.winnerIndex).toBe(1);
    expect(result.abstained).toBe(false);
    expect(result.reason).toContain("compositeScore=3");
  });

  it("abstains when all patches regress below minCompositeScore", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: -2, passing: [], failing: ["t1"] }))
      .mockResolvedValueOnce(fakeScore({ composite: -1, passing: [], failing: ["t1"] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "p1", newContent: "x" }] },
      { files: [{ path: "p2", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts, { minCompositeScore: 0 });
    expect(result.abstained).toBe(true);
    expect(result.reason).toContain("no patch met minCompositeScore");
  });

  it("abstains when best score <= abstainThreshold", async () => {
    scorePatchSpy.mockResolvedValueOnce(
      fakeScore({ composite: 0, passing: ["a"], failing: [] }),
    );
    const patches: PatchDescriptor[] = [{ files: [{ path: "p", newContent: "x" }] }];
    const result = await voteOnPatches(patches, defaultOpts, {
      minCompositeScore: 0,
      abstainThreshold: 0,
    });
    expect(result.abstained).toBe(true);
    expect(result.reason).toContain("abstainThreshold");
  });

  it("never abstains when abstainThreshold = -Infinity", async () => {
    scorePatchSpy.mockResolvedValueOnce(
      fakeScore({ composite: -5, passing: [], failing: ["t1"] }),
    );
    const patches: PatchDescriptor[] = [{ files: [{ path: "p", newContent: "x" }] }];
    const result = await voteOnPatches(patches, defaultOpts, {
      minCompositeScore: -Infinity,
      abstainThreshold: -Infinity,
    });
    expect(result.abstained).toBe(false);
    expect(result.winnerIndex).toBe(0);
  });

  it("ties broken by smaller diff when preferSmaller=true", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 5, passing: ["a"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 5, passing: ["a"], failing: [] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "big", newContent: "x".repeat(1000) }] },
      { files: [{ path: "small", newContent: "y" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts);
    expect(result.winnerIndex).toBe(1);
  });

  it("preserves insertion order when preferSmaller=false", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 5, passing: ["a"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 5, passing: ["a"], failing: [] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "big", newContent: "x".repeat(1000) }] },
      { files: [{ path: "small", newContent: "y" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts, {
      preferSmaller: false,
      abstainThreshold: -Infinity,
    });
    expect(result.winnerIndex).toBe(0);
  });

  it("computes consensus passing: tests all patches pass", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["t1", "t2"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["t1", "t2", "t3"], failing: [] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "p1", newContent: "x" }] },
      { files: [{ path: "p2", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts);
    expect(result.consensusPassing).toEqual(["t1", "t2"]);
  });

  it("computes consensus failing: tests all patches fail", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: [], failing: ["bad"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: [], failing: ["bad"] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "p1", newContent: "x" }] },
      { files: [{ path: "p2", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts, { minCompositeScore: -Infinity });
    expect(result.consensusFailing).toEqual(["bad"]);
  });

  it("computes contentious tests: at least one patch passes, at least one fails", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["t1"], failing: ["t2"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["t2"], failing: ["t1"] }));

    const patches: PatchDescriptor[] = [
      { files: [{ path: "p1", newContent: "x" }] },
      { files: [{ path: "p2", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts);
    expect([...result.contentiousTests].sort()).toEqual(["t1", "t2"]);
    expect(result.consensusPassing).toEqual([]);
    expect(result.consensusFailing).toEqual([]);
  });
});

describe("summariseVote", () => {
  it("includes abstain marker when abstained", () => {
    const out = summariseVote({
      winnerIndex: null,
      reason: "all regressed",
      scores: [],
      consensusPassing: [],
      consensusFailing: [],
      contentiousTests: [],
      abstained: true,
      strategy: "single-score",
      eloRanking: null,
    });
    expect(out).toContain("ABSTAIN");
  });

  it("includes winner index when not abstained", () => {
    const out = summariseVote({
      winnerIndex: 2,
      reason: "best",
      scores: [],
      consensusPassing: [],
      consensusFailing: [],
      contentiousTests: [],
      abstained: false,
      strategy: "single-score",
      eloRanking: null,
    });
    expect(out).toContain("winner = patch #2");
  });

  it("truncates contentious list to 5", () => {
    const out = summariseVote({
      winnerIndex: 0,
      reason: "x",
      scores: [],
      consensusPassing: [],
      consensusFailing: [],
      contentiousTests: ["a", "b", "c", "d", "e", "f", "g"],
      abstained: false,
      strategy: "single-score",
      eloRanking: null,
    });
    expect(out).toContain("…");
  });
});

describe("voteOnPatches — strategy: 'elo-tournament'", () => {
  let scorePatchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    scorePatchSpy = vi.spyOn(patchScorerModule, "scorePatch");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const defaultOpts = {
    workDir: process.cwd(),
    testCommand: ["node", "-e", "0"],
    useShadowGit: false,
  };

  // 4-candidate, 3-round fixture. Composite scores are strictly
  // ordered so the Elo ranking is fully determined by the pairwise
  // judge (highest composite wins each match) — no randomness in
  // outcomes, just deterministic Swiss pairing seeded with eloSeed.
  const FOUR_PATCHES: PatchDescriptor[] = [
    { files: [{ path: "p0.ts", newContent: "x" }] },
    { files: [{ path: "p1.ts", newContent: "x" }] },
    { files: [{ path: "p2.ts", newContent: "x" }] },
    { files: [{ path: "p3.ts", newContent: "x" }] },
  ];

  function mockFourPatches(): void {
    // p0=1, p1=4, p2=2, p3=3 — winner under either strategy is p1.
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 1, passing: ["a"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 4, passing: ["a", "b", "c", "d"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"], failing: [] }));
  }

  it("4-candidate / 3-round fixture produces deterministic ranking", async () => {
    mockFourPatches();
    const result = await voteOnPatches(FOUR_PATCHES, defaultOpts, {
      strategy: "elo-tournament",
      eloRounds: 3,
      eloSeed: 42,
    });
    expect(result.strategy).toBe("elo-tournament");
    expect(result.abstained).toBe(false);
    expect(result.winnerIndex).toBe(1);
    expect(result.eloRanking).not.toBeNull();
    const ranking = result.eloRanking;
    if (!ranking) throw new Error("expected eloRanking");
    // Final order by patch payload (original index) must be: 1 > 3 > 2 > 0
    // because higher compositeScore wins every match.
    expect(ranking.ratings.map((r) => r.payload)).toEqual([1, 3, 2, 0]);
    // 3 rounds * 2 pairs = 6 matches; payload is the index.
    expect(ranking.matchLog).toHaveLength(6);
    // The top contestant should have only wins (no draws or losses)
    // because compositeScore=4 beats all others.
    expect(ranking.ratings[0]?.wins).toBe(3);
    expect(ranking.ratings[0]?.losses).toBe(0);
    expect(ranking.ratings[0]?.draws).toBe(0);
    // The reason string mentions elo-tournament + seed for observability.
    expect(result.reason).toContain("elo-tournament");
    expect(result.reason).toContain("seed=42");
  });

  it("same seed produces identical ranking across runs (determinism)", async () => {
    mockFourPatches();
    const r1 = await voteOnPatches(FOUR_PATCHES, defaultOpts, {
      strategy: "elo-tournament",
      eloRounds: 3,
      eloSeed: 7,
    });
    mockFourPatches();
    const r2 = await voteOnPatches(FOUR_PATCHES, defaultOpts, {
      strategy: "elo-tournament",
      eloRounds: 3,
      eloSeed: 7,
    });
    const ratings1 = r1.eloRanking?.ratings.map((r) => ({
      id: r.id,
      payload: r.payload,
      rating: r.rating,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
    }));
    const ratings2 = r2.eloRanking?.ratings.map((r) => ({
      id: r.id,
      payload: r.payload,
      rating: r.rating,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
    }));
    expect(ratings1).toEqual(ratings2);
    expect(r1.winnerIndex).toBe(r2.winnerIndex);
  });

  it("default strategy stays single-score (backwards-compat: eloRanking=null)", async () => {
    mockFourPatches();
    const result = await voteOnPatches(FOUR_PATCHES, defaultOpts);
    expect(result.strategy).toBe("single-score");
    expect(result.eloRanking).toBeNull();
    expect(result.winnerIndex).toBe(1);
  });

  it("elo strategy respects minCompositeScore filter", async () => {
    // p0=-1 (filtered out), p1=4, p2=2, p3=3 — only 3 eligible.
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: -1, passing: [], failing: ["t1"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 4, passing: ["a", "b", "c", "d"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 2, passing: ["a", "b"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 3, passing: ["a", "b", "c"], failing: [] }));
    const result = await voteOnPatches(FOUR_PATCHES, defaultOpts, {
      strategy: "elo-tournament",
      eloRounds: 2,
      eloSeed: 13,
    });
    expect(result.winnerIndex).toBe(1);
    expect(result.eloRanking?.ratings).toHaveLength(3);
    // Patch index 0 must NOT appear in the tournament.
    const ids = result.eloRanking?.ratings.map((r) => r.payload) ?? [];
    expect(ids).not.toContain(0);
  });

  it("elo strategy short-circuits on single eligible patch", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: -1, passing: [], failing: ["t1"] }))
      .mockResolvedValueOnce(fakeScore({ composite: 5, passing: ["a", "b"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: -2, passing: [], failing: ["t2"] }));
    const patches: PatchDescriptor[] = [
      { files: [{ path: "p0", newContent: "x" }] },
      { files: [{ path: "p1", newContent: "x" }] },
      { files: [{ path: "p2", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts, {
      strategy: "elo-tournament",
      eloSeed: 1,
    });
    expect(result.winnerIndex).toBe(1);
    expect(result.eloRanking?.ratings).toHaveLength(1);
    expect(result.eloRanking?.matchLog).toHaveLength(0);
    expect(result.reason).toContain("1 eligible patch");
  });

  it("elo strategy still abstains when best <= abstainThreshold", async () => {
    scorePatchSpy
      .mockResolvedValueOnce(fakeScore({ composite: 0, passing: ["a"], failing: [] }))
      .mockResolvedValueOnce(fakeScore({ composite: 0, passing: ["a"], failing: [] }));
    const patches: PatchDescriptor[] = [
      { files: [{ path: "p0", newContent: "x" }] },
      { files: [{ path: "p1", newContent: "x" }] },
    ];
    const result = await voteOnPatches(patches, defaultOpts, {
      strategy: "elo-tournament",
      minCompositeScore: 0,
      abstainThreshold: 0,
      eloSeed: 99,
    });
    expect(result.abstained).toBe(true);
    expect(result.winnerIndex).toBeNull();
    // Elo ranking is still attached (caller may want to inspect it
    // even though the abstain gate fired).
    expect(result.eloRanking).not.toBeNull();
  });

  it("summariseVote includes elo ratings when strategy is elo-tournament", async () => {
    mockFourPatches();
    const result = await voteOnPatches(FOUR_PATCHES, defaultOpts, {
      strategy: "elo-tournament",
      eloRounds: 2,
      eloSeed: 11,
    });
    const out = summariseVote(result);
    expect(out).toContain("Elo ratings");
    expect(out).toMatch(/#1=\d+\.\d/);
  });
});

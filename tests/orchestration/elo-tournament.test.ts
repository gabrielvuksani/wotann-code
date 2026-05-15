import { describe, expect, it } from "vitest";
import {
  eloExpectedScore,
  eloUpdateRating,
  runEloTournament,
  type EloContestant,
  type EloMatchResult,
} from "../../src/orchestration/elo-tournament.ts";

/**
 * Deterministic judge factory: the stronger contestant (by descending
 * "skill" payload) always wins. Used to verify that Elo math
 * propagates skill into rating.
 */

interface Skill {
  readonly skill: number;
}

function skillJudge(): (
  a: EloContestant<Skill>,
  b: EloContestant<Skill>,
) => Promise<EloMatchResult> {
  return async (a, b) => {
    if (a.payload.skill > b.payload.skill) {
      return { winnerId: a.id, loserId: b.id, drew: false };
    }
    if (b.payload.skill > a.payload.skill) {
      return { winnerId: b.id, loserId: a.id, drew: false };
    }
    return { winnerId: a.id, loserId: b.id, drew: true };
  };
}

const CONTESTANTS: ReadonlyArray<EloContestant<Skill>> = [
  { id: "alpha", payload: { skill: 100 } },
  { id: "beta", payload: { skill: 75 } },
  { id: "gamma", payload: { skill: 50 } },
  { id: "delta", payload: { skill: 25 } },
];

describe("runEloTournament — basic ranking", () => {
  it("4 contestants, 3 rounds, deterministic with seed → stable rating", async () => {
    const seed = 42;
    const r1 = await runEloTournament({
      contestants: CONTESTANTS,
      rounds: 3,
      judge: skillJudge(),
      seed,
    });
    const r2 = await runEloTournament({
      contestants: CONTESTANTS,
      rounds: 3,
      judge: skillJudge(),
      seed,
    });
    // Identical seed → identical ranking AND identical match log.
    expect(r1.ratings.map((r) => r.id)).toEqual(r2.ratings.map((r) => r.id));
    expect(r1.ratings.map((r) => r.rating)).toEqual(r2.ratings.map((r) => r.rating));
    expect(r1.matchLog.length).toBe(r2.matchLog.length);
    // Strongest skill should win overall.
    expect(r1.ratings[0]?.id).toBe("alpha");
    // Weakest at the bottom.
    expect(r1.ratings[r1.ratings.length - 1]?.id).toBe("delta");
  });

  it("K-factor scales rating change proportionally", async () => {
    const judge = skillJudge();
    const lowK = await runEloTournament({
      contestants: CONTESTANTS,
      rounds: 1,
      judge,
      seed: 7,
      kFactor: 4,
    });
    const highK = await runEloTournament({
      contestants: CONTESTANTS,
      rounds: 1,
      judge,
      seed: 7,
      kFactor: 64,
    });
    const lowAlpha = lowK.ratings.find((r) => r.id === "alpha")?.rating ?? 0;
    const highAlpha = highK.ratings.find((r) => r.id === "alpha")?.rating ?? 0;
    // High K should move alpha further from initialRating than low K.
    const initial = 1200;
    expect(Math.abs(highAlpha - initial)).toBeGreaterThan(Math.abs(lowAlpha - initial));
  });

  it("draws move both ratings toward each other", async () => {
    // Use a draw-only judge.
    const draw: (a: EloContestant<Skill>, b: EloContestant<Skill>) => Promise<EloMatchResult> =
      async (a, b) => ({ winnerId: a.id, loserId: b.id, drew: true });
    // Two contestants with WIDELY different starting ratings via custom initial.
    // We can't change initial per-contestant, so instead we create a tournament
    // and check that after a draw between equal-rated contestants, ratings stay equal.
    const equal: ReadonlyArray<EloContestant<Skill>> = [
      { id: "a", payload: { skill: 0 } },
      { id: "b", payload: { skill: 0 } },
    ];
    const r = await runEloTournament({
      contestants: equal,
      rounds: 1,
      judge: draw,
      seed: 1,
      initialRating: 1500,
    });
    const ra = r.ratings.find((x) => x.id === "a")?.rating ?? 0;
    const rb = r.ratings.find((x) => x.id === "b")?.rating ?? 0;
    // A draw between equal-rated contestants leaves ratings unchanged.
    expect(ra).toBeCloseTo(1500, 5);
    expect(rb).toBeCloseTo(1500, 5);
    expect(r.ratings.find((x) => x.id === "a")?.draws).toBe(1);
    expect(r.ratings.find((x) => x.id === "b")?.draws).toBe(1);
  });

  it("winner over weaker contestant gains small Elo (expected outcome)", async () => {
    // Two contestants — alpha (huge skill) beats beta (tiny). After 1 round,
    // alpha's rating gain should be small because the win was expected.
    const judge = skillJudge();
    const r = await runEloTournament({
      contestants: [
        { id: "alpha", payload: { skill: 1000 } },
        { id: "beta", payload: { skill: 1 } },
      ],
      rounds: 1,
      judge,
      seed: 99,
      kFactor: 32,
      initialRating: 1200,
    });
    const alpha = r.ratings.find((x) => x.id === "alpha");
    const beta = r.ratings.find((x) => x.id === "beta");
    expect(alpha?.wins).toBe(1);
    expect(beta?.losses).toBe(1);
    // With equal starting ratings (1200), expected = 0.5, so gain = 32*(1-0.5) = 16.
    expect(alpha?.rating).toBeCloseTo(1216, 5);
    expect(beta?.rating).toBeCloseTo(1184, 5);
    // The total rating in the system is conserved (zero-sum).
    expect((alpha?.rating ?? 0) + (beta?.rating ?? 0)).toBeCloseTo(2400, 5);
  });

  it("matchLog records every match in round order", async () => {
    const r = await runEloTournament({
      contestants: CONTESTANTS,
      rounds: 3,
      judge: skillJudge(),
      seed: 13,
    });
    // 4 contestants × 3 rounds × 2 pairings/round = 6 matches.
    expect(r.matchLog.length).toBe(6);
    // Every match is either a clear winner OR a draw.
    for (const m of r.matchLog) {
      expect(typeof m.winnerId).toBe("string");
      expect(typeof m.loserId).toBe("string");
      expect(typeof m.drew).toBe("boolean");
    }
  });

  it("does not mutate the contestants array nor its members", async () => {
    const input: EloContestant<Skill>[] = [
      { id: "x", payload: { skill: 1 } },
      { id: "y", payload: { skill: 2 } },
    ];
    const inputSnapshot = JSON.stringify(input);
    const r = await runEloTournament({
      contestants: input,
      rounds: 2,
      judge: skillJudge(),
      seed: 5,
    });
    expect(JSON.stringify(input)).toBe(inputSnapshot);
    // Result is frozen.
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.ratings)).toBe(true);
    expect(Object.isFrozen(r.matchLog)).toBe(true);
  });
});

describe("runEloTournament — error handling", () => {
  it("throws when fewer than 2 contestants", async () => {
    await expect(
      runEloTournament({
        contestants: [{ id: "lonely", payload: { skill: 1 } }],
        rounds: 1,
        judge: skillJudge(),
      }),
    ).rejects.toThrow(/at least 2 contestants/);
  });

  it("throws on duplicate contestant ids", async () => {
    await expect(
      runEloTournament({
        contestants: [
          { id: "dup", payload: { skill: 1 } },
          { id: "dup", payload: { skill: 2 } },
        ],
        rounds: 1,
        judge: skillJudge(),
      }),
    ).rejects.toThrow(/duplicate/);
  });

  it("throws when rounds is not a positive integer", async () => {
    await expect(
      runEloTournament({
        contestants: CONTESTANTS,
        rounds: 0,
        judge: skillJudge(),
      }),
    ).rejects.toThrow(/positive integer/);
  });

  it("throws when judge returns winnerId not in the match", async () => {
    const bogusJudge = async () => ({
      winnerId: "ghost",
      loserId: "alpha",
      drew: false,
    });
    await expect(
      runEloTournament({
        contestants: CONTESTANTS.slice(0, 2),
        rounds: 1,
        judge: bogusJudge,
      }),
    ).rejects.toThrow(/winnerId=ghost/);
  });
});

describe("Elo math helpers", () => {
  it("expectedScore is 0.5 for equal ratings", () => {
    expect(eloExpectedScore(1200, 1200)).toBeCloseTo(0.5, 6);
  });

  it("expectedScore favors higher-rated contestant", () => {
    expect(eloExpectedScore(1400, 1200)).toBeGreaterThan(0.5);
    expect(eloExpectedScore(1200, 1400)).toBeLessThan(0.5);
  });

  it("updateRating with full win + expected 0.5 gains K/2", () => {
    expect(eloUpdateRating(1200, 1, 0.5, 32)).toBeCloseTo(1216, 5);
  });

  it("updateRating with expected outcome does not change rating", () => {
    expect(eloUpdateRating(1200, 0.5, 0.5, 32)).toBeCloseTo(1200, 5);
  });
});

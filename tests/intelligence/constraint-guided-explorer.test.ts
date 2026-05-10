import { describe, expect, it } from "vitest";
import {
  adaptiveReorder,
  exploreAdaptive,
  exploreWithConstraints,
  updateHistory,
  type Candidate,
  type ConstraintHistory,
  type NamedConstraint,
} from "../../src/intelligence/research-loops/constraint-guided-explorer.js";

const CANDIDATES: readonly Candidate[] = Object.freeze([
  { id: "a", content: "ALPHA fast peer-reviewed 2024" },
  { id: "b", content: "beta fast preprint 2023" },
  { id: "c", content: "gamma slow peer-reviewed 2024" },
  { id: "d", content: "delta junk 2010" },
]);

const PEER_REVIEWED: NamedConstraint = Object.freeze({
  name: "peer-reviewed",
  fn: async (c: Candidate) => (c.content.includes("peer-reviewed") ? 1 : 0),
  estimatedCost: 1,
  threshold: 0.5,
});

const RECENT: NamedConstraint = Object.freeze({
  name: "recent-2024",
  fn: async (c: Candidate) => (c.content.includes("2024") ? 1 : 0),
  estimatedCost: 1,
  threshold: 0.5,
});

const FAST: NamedConstraint = Object.freeze({
  name: "fast",
  fn: async (c: Candidate) => (c.content.includes("fast") ? 1 : 0),
  estimatedCost: 5,
  threshold: 0.5,
});

describe("exploreWithConstraints", () => {
  it("returns empty for empty candidates", async () => {
    const r = await exploreWithConstraints([], [PEER_REVIEWED]);
    expect(r.survivors).toHaveLength(0);
    expect(r.eliminated).toHaveLength(0);
  });

  it("passes all candidates through when no constraints", async () => {
    const r = await exploreWithConstraints(CANDIDATES, []);
    expect(r.survivors).toHaveLength(4);
    expect(r.eliminated).toHaveLength(0);
  });

  it("eliminates candidates that fail any constraint", async () => {
    const r = await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED, RECENT]);
    // a (peer-reviewed + 2024) — passes both
    // b (preprint + 2023) — fails peer-reviewed
    // c (peer-reviewed + 2024) — passes both
    // d (junk + 2010) — fails both
    expect(r.survivors.map((s) => s.candidate.id).sort()).toEqual(["a", "c"]);
    expect(r.eliminated).toHaveLength(2);
  });

  it("short-circuits — eliminated candidates skip remaining constraints", async () => {
    let fastInvocations = 0;
    const fastSpy: NamedConstraint = {
      name: "fast",
      fn: async (c) => {
        fastInvocations += 1;
        return c.content.includes("fast") ? 1 : 0;
      },
      estimatedCost: 5,
      threshold: 0.5,
    };
    await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED, fastSpy]);
    // Only a + c pass peer-reviewed, so fast runs only on those 2.
    expect(fastInvocations).toBe(2);
  });

  it("computes stats per constraint", async () => {
    const r = await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED]);
    expect(r.stats).toHaveLength(1);
    expect(r.stats[0]?.constraintName).toBe("peer-reviewed");
    expect(r.stats[0]?.evaluated).toBe(4);
    expect(r.stats[0]?.eliminated).toBe(2);
    expect(r.stats[0]?.avgScore).toBe(0.5);
  });

  it("sorts survivors by total score descending", async () => {
    const partialPeer: NamedConstraint = {
      name: "partial-peer",
      fn: async (c) => (c.content.includes("peer-reviewed") ? 1 : 0.6),
      estimatedCost: 1,
      threshold: 0.5,
    };
    const r = await exploreWithConstraints(CANDIDATES, [partialPeer]);
    const scores = r.survivors.map((s) => s.score);
    for (let i = 0; i < scores.length - 1; i += 1) {
      expect(scores[i]).toBeGreaterThanOrEqual(scores[i + 1]!);
    }
  });

  it("clamps invalid scores to [0,1]", async () => {
    const evil: NamedConstraint = {
      name: "evil",
      fn: async () => 999,
      estimatedCost: 1,
      threshold: 0.5,
    };
    const r = await exploreWithConstraints(CANDIDATES, [evil]);
    for (const s of r.survivors) {
      const score = s.perConstraintScores.find((p) => p.name === "evil")?.score;
      expect(score).toBe(1);
    }
  });

  it("treats NaN scores as 0 (eliminated)", async () => {
    const evil: NamedConstraint = {
      name: "nan-evil",
      fn: async () => NaN,
      estimatedCost: 1,
      threshold: 0.5,
    };
    const r = await exploreWithConstraints(CANDIDATES, [evil]);
    expect(r.survivors).toHaveLength(0);
  });
});

describe("adaptiveReorder", () => {
  it("falls back to estimatedCost when no history", () => {
    const ordered = adaptiveReorder([FAST, PEER_REVIEWED, RECENT], []);
    // PEER_REVIEWED + RECENT have cost 1, FAST has cost 5; cheap-first
    expect(ordered[0]?.name).not.toBe("fast");
  });

  it("prioritizes constraints with high elimination-per-cost ratio", () => {
    const history: readonly ConstraintHistory[] = [
      { constraintName: "fast", totalRuns: 100, totalEliminated: 90, avgCostMs: 10 },
      { constraintName: "peer-reviewed", totalRuns: 100, totalEliminated: 10, avgCostMs: 1 },
    ];
    // fast: (90/100) / 10 = 0.009
    // peer-reviewed: (10/100) / 1 = 0.1
    // peer-reviewed should rank higher (better elim-per-cost)
    const ordered = adaptiveReorder([FAST, PEER_REVIEWED], history);
    expect(ordered[0]?.name).toBe("peer-reviewed");
  });

  it("does not mutate input", () => {
    const original = [FAST, PEER_REVIEWED, RECENT];
    const orderedRef = adaptiveReorder(original, []);
    expect(original).toEqual([FAST, PEER_REVIEWED, RECENT]);
    expect(orderedRef).not.toBe(original);
  });
});

describe("updateHistory", () => {
  it("creates history entries from fresh stats", async () => {
    const result = await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED]);
    const newHist = updateHistory([], result, { "peer-reviewed": 5 });
    expect(newHist).toHaveLength(1);
    expect(newHist[0]?.totalEliminated).toBe(2);
    expect(newHist[0]?.totalRuns).toBe(4);
  });

  it("accumulates across runs", async () => {
    const r1 = await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED]);
    const h1 = updateHistory([], r1, { "peer-reviewed": 5 });
    const r2 = await exploreWithConstraints(CANDIDATES, [PEER_REVIEWED]);
    const h2 = updateHistory(h1, r2, { "peer-reviewed": 5 });
    expect(h2[0]?.totalRuns).toBe(8);
    expect(h2[0]?.totalEliminated).toBe(4);
  });
});

describe("exploreAdaptive end-to-end", () => {
  it("reorders, runs, and emits updated history", async () => {
    const r = await exploreAdaptive(
      CANDIDATES,
      [FAST, PEER_REVIEWED],
      [],
      { fast: 10, "peer-reviewed": 1 },
    );
    expect(r.result.survivors.length).toBeGreaterThan(0);
    expect(r.history).toHaveLength(2);
  });
});

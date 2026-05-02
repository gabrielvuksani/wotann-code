/**
 * Tests for reranker (haystack port).
 *
 * Coverage:
 *  1. RRF fuses two ranked lists by reciprocal rank.
 *  2. RRF deduplicates by doc id.
 *  3. RRF reranker fuses caller-supplied alternative rankings.
 *  4. crossEncoderRerank invokes scoreFn and sorts descending.
 *  5. crossEncoderRerank tolerates non-finite scores.
 *  6. identityReranker preserves order with monotonic scores.
 */

import { describe, expect, it } from "vitest";

import {
  crossEncoderRerank,
  identityReranker,
  reciprocalRankFusion,
  reciprocalRankFusionReranker,
} from "../../src/rag/reranker.js";

describe("reranker", () => {
  it("RRF fuses two ranked lists", () => {
    const out = reciprocalRankFusion([
      { docs: [{ id: "a", text: "", score: 1 }, { id: "b", text: "", score: 1 }] },
      { docs: [{ id: "b", text: "", score: 1 }, { id: "c", text: "", score: 1 }] },
    ]);
    expect(out.length).toBe(3);
    // b appears in both → highest fused score.
    expect(out[0]?.id).toBe("b");
  });

  it("RRF deduplicates by doc id and aggregates contributions", () => {
    const out = reciprocalRankFusion([
      { docs: [{ id: "x", text: "", score: 1 }] },
      { docs: [{ id: "x", text: "", score: 1 }] },
      { docs: [{ id: "x", text: "", score: 1 }] },
    ]);
    expect(out.length).toBe(1);
    expect(out[0]?.id).toBe("x");
    // 3 lists, all rank 0, k=60 → 3 * 1/61
    expect(out[0]?.score).toBeCloseTo(3 / 61, 6);
  });

  it("reciprocalRankFusionReranker fuses extra rankings with input order", async () => {
    const r = reciprocalRankFusionReranker(async (_q, docs) => [
      { docs: [...docs].reverse() },
    ]);
    const out = await r.rerank("q", [
      { id: "a", text: "", score: 1 },
      { id: "b", text: "", score: 1 },
      { id: "c", text: "", score: 1 },
    ]);
    expect(out.length).toBe(3);
    // Two opposite orderings → ties; deterministic by sort stability.
    expect(new Set(out.map((d) => d.id))).toEqual(new Set(["a", "b", "c"]));
  });

  it("crossEncoderRerank sorts descending by scoreFn output", async () => {
    const rr = crossEncoderRerank((_q, txt) => txt.length);
    const out = await rr.rerank("q", [
      { id: "short", text: "hi", score: 0 },
      { id: "long", text: "hello world", score: 0 },
      { id: "mid", text: "hello", score: 0 },
    ]);
    expect(out.map((d) => d.id)).toEqual(["long", "mid", "short"]);
  });

  it("crossEncoderRerank coerces non-finite to 0", async () => {
    const rr = crossEncoderRerank(() => Number.NaN);
    const out = await rr.rerank("q", [{ id: "a", text: "x", score: 0 }]);
    expect(out[0]?.score).toBe(0);
  });

  it("identityReranker preserves input order with descending scores", async () => {
    const rr = identityReranker();
    const out = await rr.rerank("q", [
      { id: "a", text: "x", score: 0 },
      { id: "b", text: "y", score: 0 },
      { id: "c", text: "z", score: 0 },
    ]);
    expect(out.map((d) => d.id)).toEqual(["a", "b", "c"]);
    const scores = out.map((d) => d.score);
    expect(scores[0]).toBeGreaterThan(scores[1] ?? -Infinity);
  });
});

/**
 * Tests for Mem0Retriever (`src/memory/mem0-retriever.ts`).
 *
 * Coverage:
 *  1. Empty facts → empty (frozen) array, NOT a throw.
 *  2. Empty query → throws (honest, not silent).
 *  3. Token-overlap (BM25 surrogate) ranks matching facts higher.
 *  4. Entity-match boosts facts with query-token entities.
 *  5. Recency-decay favours recent facts at the same other scores.
 *  6. Top-k cap respected.
 *  7. Caller-supplied weights override defaults.
 *  8. Caller-supplied embedder is used.
 */

import { describe, expect, it } from "vitest";

import {
  Mem0Retriever,
  createMem0Retriever,
  mem0Retrieve,
  DEFAULT_MEM0_WEIGHTS,
} from "../../src/memory/mem0-retriever.js";
import type { Mem0V3Fact } from "../../src/memory/mem0-store.js";

const NOW = 1_700_000_000_000;

function fact(id: string, text: string, opts: Partial<Mem0V3Fact> = {}): Mem0V3Fact {
  return Object.freeze({
    id,
    text,
    sourceTurn: 0,
    timestamp: NOW,
    entities: opts.entities ?? Object.freeze([]),
    ...opts,
  });
}

describe("Mem0Retriever", () => {
  it("returns empty frozen array on empty facts", () => {
    const r = new Mem0Retriever().retrieve({ query: "anything", facts: [] });
    expect(r).toEqual([]);
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("throws on empty query (honest, not silent)", () => {
    expect(() => new Mem0Retriever().retrieve({ query: "", facts: [fact("a", "x")] })).toThrow();
  });

  it("ranks token-overlap matches higher than unrelated facts", () => {
    const facts = [
      fact("match", "Reykjavik flight is booked."),
      fact("noise", "Lunch order was placed."),
    ];
    const ranked = new Mem0Retriever().retrieve({
      query: "Reykjavik flight",
      facts,
      now: () => NOW,
    });
    expect(ranked[0]?.fact.id).toBe("match");
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });

  it("entity-match boosts facts whose entities appear in the query", () => {
    const r = new Mem0Retriever({
      // Drop other signals so we observe the entity signal in isolation.
      weights: { alpha: 0, beta: 0, gamma: 1, delta: 0 },
      embed: () => [0],
    });
    const facts = [
      fact("with-ent", "It happened.", { entities: ["Reykjavik"] }),
      fact("no-ent", "Reykjavik was mentioned without tagging."),
    ];
    const ranked = r.retrieve({ query: "Reykjavik", facts, now: () => NOW });
    expect(ranked[0]?.fact.id).toBe("with-ent");
    expect(ranked[0]?.components.entityMatch).toBeGreaterThan(0);
  });

  it("recency-decay favours newer facts when other signals tie", () => {
    const r = new Mem0Retriever({
      // Force decay signal to dominate.
      weights: { alpha: 0, beta: 0, gamma: 0, delta: 1, tauMs: 1000 },
      embed: () => [0],
    });
    const facts = [
      fact("old", "tied text", { timestamp: NOW - 1_000_000 }),
      fact("new", "tied text", { timestamp: NOW }),
    ];
    const ranked = r.retrieve({ query: "tied", facts, now: () => NOW });
    expect(ranked[0]?.fact.id).toBe("new");
  });

  it("respects top-k cap", () => {
    const r = new Mem0Retriever();
    const facts = Array.from({ length: 25 }, (_, i) => fact(`f${i}`, `text ${i}`));
    const ranked = r.retrieve({ query: "text", facts, k: 3 });
    expect(ranked.length).toBe(3);
  });

  it("caller-supplied weights override defaults", () => {
    const r = new Mem0Retriever({
      weights: { alpha: 0, beta: 0, gamma: 0, delta: 0 },
      embed: () => [1],
    });
    const ranked = r.retrieve({ query: "x", facts: [fact("a", "x")] });
    expect(ranked[0]?.score).toBe(0);
  });

  it("uses caller-supplied embedder", () => {
    let called = 0;
    const embed = (text: string): readonly number[] => {
      called += 1;
      return [text.length];
    };
    const r = createMem0Retriever({ embed });
    r.retrieve({ query: "hello", facts: [fact("a", "world")] });
    expect(called).toBeGreaterThan(0);
  });

  it("mem0Retrieve one-shot helper works + DEFAULT_MEM0_WEIGHTS is frozen", () => {
    expect(Object.isFrozen(DEFAULT_MEM0_WEIGHTS)).toBe(true);
    const ranked = mem0Retrieve({ query: "x", facts: [fact("a", "x")] });
    expect(ranked.length).toBe(1);
    expect(Object.isFrozen(ranked[0])).toBe(true);
  });
});

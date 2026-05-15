import { describe, it, expect } from "vitest";
import { ResearchResultsCollector } from "../../../src/intelligence/research-loops/results-collector.js";
import type { SearchHit } from "../../../src/intelligence/research-loops/strategies/base-strategy.js";

const hit = (url: string, i = 0): SearchHit => ({
  title: `Hit ${i}`,
  url,
  snippet: `snippet ${i}`,
});

describe("ResearchResultsCollector", () => {
  it("assigns monotonic 1-based indices", () => {
    const c = new ResearchResultsCollector();
    const ids = c.addResults([hit("a"), hit("b"), hit("c")], "src");
    expect([...ids]).toEqual([1, 2, 3]);
    expect(c.size()).toBe(3);
  });

  it("dedupes by URL — same URL reuses existing index", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a")], "src");
    const ids = c.addResults([hit("a"), hit("b")], "src2");
    expect([...ids]).toEqual([1, 2]);
    expect(c.size()).toBe(2);
  });

  it("returns frozen citations slice", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a")], "src");
    const cs = c.citations();
    expect(Object.isFrozen(cs)).toBe(true);
  });

  it("skips malformed entries but preserves positional length with 0 sentinel", () => {
    const c = new ResearchResultsCollector();
    const ids = c.addResults([{} as SearchHit, hit("a")], "src");
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe(0);
    expect(ids[1]).toBe(1);
  });

  it("empty input returns empty frozen array", () => {
    const c = new ResearchResultsCollector();
    const ids = c.addResults([], "src");
    expect([...ids]).toEqual([]);
    expect(Object.isFrozen(ids)).toBe(true);
  });

  it("setConfidence downgrades existing citation without re-indexing", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a")], "src");
    expect(c.setConfidence(1, "medium")).toBe(true);
    expect(c.citations()[0]?.confidence).toBe("medium");
    expect(c.size()).toBe(1);
  });

  it("setConfidence returns false for unknown index", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a")], "src");
    expect(c.setConfidence(99, "rejected")).toBe(false);
    expect(c.setConfidence(0, "rejected")).toBe(false);
    expect(c.setConfidence(-1, "rejected")).toBe(false);
  });

  it("citationsAtConfidence filters correctly", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a"), hit("b"), hit("c")], "src");
    c.setConfidence(2, "medium");
    expect(c.citationsAtConfidence("high")).toHaveLength(2);
    expect(c.citationsAtConfidence("medium")).toHaveLength(1);
  });

  it("clear resets state", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a"), hit("b")], "src");
    c.clear();
    expect(c.size()).toBe(0);
    // After clear, new entries start from 1 again.
    const ids = c.addResults([hit("a")], "src");
    expect(ids[0]).toBe(1);
  });

  it("snapshot returns frozen { citations, size }", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a")], "src");
    const snap = c.snapshot();
    expect(snap.size).toBe(1);
    expect(snap.citations).toHaveLength(1);
    expect(Object.isFrozen(snap)).toBe(true);
  });

  it("falls back to sourceEngine=sourceId when hit lacks one", () => {
    const c = new ResearchResultsCollector();
    c.addResults([hit("a", 1)], "duck");
    expect(c.citations()[0]?.hit.sourceEngine).toBe("duck");
  });

  it("preserves hit's own sourceEngine if present", () => {
    const c = new ResearchResultsCollector();
    c.addResults([{ ...hit("a"), sourceEngine: "searx" }], "duck");
    expect(c.citations()[0]?.hit.sourceEngine).toBe("searx");
  });
});

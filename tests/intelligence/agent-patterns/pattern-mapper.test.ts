import { describe, it, expect } from "vitest";
import {
  suggestPatterns,
  suggestPatternsWithFallback,
  PATTERN_SUGGESTION_DEFAULT_LIMIT,
} from "../../../src/intelligence/agent-patterns/pattern-mapper.js";

describe("suggestPatterns", () => {
  it("returns empty array on empty input", () => {
    expect(suggestPatterns("")).toEqual([]);
    expect(suggestPatterns("", 10)).toEqual([]);
  });

  it("returns empty array when limit is 0 or negative", () => {
    expect(suggestPatterns("debug a complex bug", 0)).toEqual([]);
    expect(suggestPatterns("debug a complex bug", -5)).toEqual([]);
  });

  it("respects the limit parameter", () => {
    const result = suggestPatterns("debug a complex bug with many possible causes", 2);
    expect(result.length).toBeLessThanOrEqual(2);
  });

  it("default limit is exposed and respected", () => {
    const all = suggestPatterns(
      "debug, search the space, fact check, refine, retry, vote, verify",
    );
    expect(all.length).toBeLessThanOrEqual(PATTERN_SUGGESTION_DEFAULT_LIMIT);
  });

  it("ranks by score, ties broken by name (ascending)", () => {
    const result = suggestPatterns("tool use api call shell command lookup", 5);
    expect(result.length).toBeGreaterThan(0);
    for (let i = 1; i < result.length; i++) {
      const prev = result[i - 1];
      const curr = result[i];
      if (!prev || !curr) continue;
      if (prev.score === curr.score) {
        expect(prev.pattern.name.localeCompare(curr.pattern.name)).toBeLessThanOrEqual(0);
      } else {
        expect(prev.score).toBeGreaterThan(curr.score);
      }
    }
  });

  it("matches ReAct for tool-use language", () => {
    const result = suggestPatterns(
      "I need to call a tool and search the web and run a shell command",
      5,
    );
    const names = result.map((s) => s.pattern.name);
    expect(names).toContain("ReAct");
  });

  it("matches Reflexion for retry-with-lessons language", () => {
    const result = suggestPatterns(
      "the previous attempt failed, retry with lessons learned, second attempt",
      5,
    );
    const names = result.map((s) => s.pattern.name);
    expect(names).toContain("Reflexion");
  });

  it("matches Tree-of-Thought for branching exploration", () => {
    const result = suggestPatterns(
      "complex puzzle with many possible paths, search the space",
      5,
    );
    const names = result.map((s) => s.pattern.name);
    expect(names).toContain("Tree-of-Thought");
  });

  it("matches Chain-of-Verification for fact-check", () => {
    const result = suggestPatterns("fact check before answering, reduce hallucination", 5);
    const names = result.map((s) => s.pattern.name);
    expect(names).toContain("Chain-of-Verification");
  });

  it("each suggestion has rationale and matchedSignals", () => {
    const result = suggestPatterns("debug a complex bug with many possible causes", 3);
    for (const s of result) {
      expect(s.rationale.length).toBeGreaterThan(10);
      expect(Array.isArray(s.matchedSignals)).toBe(true);
      expect(s.score).toBeGreaterThan(0);
    }
  });

  it("returns nothing when no signal matches", () => {
    const result = suggestPatterns("xxxqqqzzz unrelated nonsense gibberish", 3);
    expect(result).toEqual([]);
  });
});

describe("suggestPatternsWithFallback", () => {
  it("falls back to ReAct when no signal matches", () => {
    const result = suggestPatternsWithFallback("xxxqqqzzz unrelated nonsense", 3);
    expect(result.length).toBe(1);
    expect(result[0]?.pattern.name).toBe("ReAct");
    expect(result[0]?.score).toBe(0);
  });

  it("returns direct results when signals do match", () => {
    const result = suggestPatternsWithFallback("tool use external lookup", 3);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.score).toBeGreaterThan(0);
  });
});

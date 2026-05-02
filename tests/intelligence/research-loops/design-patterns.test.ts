/**
 * design-patterns tests — registry + selection heuristic.
 */

import { describe, it, expect } from "vitest";
import {
  listPatterns,
  getPattern,
  selectPattern,
} from "../../../src/intelligence/research-loops/design-patterns.js";

describe("listPatterns / getPattern", () => {
  it("registry has all 5 patterns", () => {
    const ids = listPatterns().map((p) => p.id).sort();
    expect(ids).toEqual([
      "Critic-Refine",
      "Plan-and-Execute",
      "ReAct",
      "Self-Consistency",
      "Tree-of-Thought",
    ]);
  });
  it("each pattern has best-for + tradeoffs + cost multiplier > 0", () => {
    for (const p of listPatterns()) {
      expect(p.bestFor.length).toBeGreaterThan(0);
      expect(p.tradeoffs.length).toBeGreaterThan(10);
      expect(p.costMultiplier).toBeGreaterThan(0);
      expect(p.triggers.length).toBeGreaterThan(0);
    }
  });
  it("getPattern returns same object as registry", () => {
    expect(getPattern("ReAct").id).toBe("ReAct");
    expect(getPattern("Tree-of-Thought").id).toBe("Tree-of-Thought");
  });
});

describe("selectPattern — selection", () => {
  it("rejects non-string input", () => {
    // @ts-expect-error fuzz
    expect(() => selectPattern(42)).toThrow(/string/);
  });
  it("empty string → ReAct default with confidence 0", () => {
    const sel = selectPattern("   ");
    expect(sel.pattern.id).toBe("ReAct");
    expect(sel.confidence).toBe(0);
    expect(sel.reason).toBe("default");
  });
  it("'review and refine the diff' → Critic-Refine", () => {
    const sel = selectPattern("review and refine the diff");
    expect(sel.pattern.id).toBe("Critic-Refine");
    expect(sel.reason).toBe("trigger-match");
    expect(sel.hits.length).toBeGreaterThan(0);
  });
  it("'solve this math: compute the answer' → Self-Consistency", () => {
    const sel = selectPattern("solve this math: compute the answer");
    expect(sel.pattern.id).toBe("Self-Consistency");
  });
  it("'lay out the plan with phases and steps' → Plan-and-Execute", () => {
    const sel = selectPattern("lay out the plan with phases and steps");
    expect(sel.pattern.id).toBe("Plan-and-Execute");
  });
  it("'enumerate alternatives in a tree' → Tree-of-Thought", () => {
    const sel = selectPattern("enumerate alternatives in a tree of branches");
    expect(sel.pattern.id).toBe("Tree-of-Thought");
  });
  it("non-matching task → ReAct default", () => {
    const sel = selectPattern("the weather is nice today and I am happy");
    expect(sel.pattern.id).toBe("ReAct");
    expect(sel.reason).toBe("default");
  });
  it("confidence is clamped to [0,1]", () => {
    const sel = selectPattern("review critique refine improve verify audit critique refine");
    expect(sel.confidence).toBeLessThanOrEqual(1);
    expect(sel.confidence).toBeGreaterThan(0);
  });
});

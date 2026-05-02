import { describe, expect, it } from "vitest";

import {
  applyHeuristics,
  extractActionItems,
  type ActionItem,
} from "../../src/intelligence/action-item-extractor.js";

describe("action-item-extractor", () => {
  describe("applyHeuristics", () => {
    it("captures 'X will Y by Z' with 0.7 confidence", () => {
      const hits = applyHeuristics("Alice will write the spec by Friday.");
      expect(hits.length).toBeGreaterThanOrEqual(1);
      const a = hits.find((h) => h.owner === "Alice");
      expect(a?.action).toContain("write the spec");
      expect(a?.due).toBe("Friday");
      expect(a?.confidence).toBe(0.7);
    });

    it("captures 'X will Y' (no by) with 0.55 confidence", () => {
      const hits = applyHeuristics("Bob will fix the build.");
      const b = hits.find((h) => h.owner === "Bob");
      expect(b?.action).toContain("fix the build");
      expect(b?.due).toBeNull();
      expect(b?.confidence).toBe(0.55);
    });

    it("captures TODO: lines", () => {
      const hits = applyHeuristics("TODO: rotate the API key");
      const t = hits.find((h) => h.action.includes("rotate the API key"));
      expect(t).toBeDefined();
      expect(t?.owner).toBeNull();
      expect(t?.confidence).toBe(0.6);
    });

    it("captures @user: assignments", () => {
      const hits = applyHeuristics("@gabriel: ship the demo");
      const g = hits.find((h) => h.owner === "gabriel");
      expect(g?.action).toContain("ship the demo");
      expect(g?.confidence).toBe(0.65);
    });

    it("returns empty for transcripts with no action items", () => {
      const hits = applyHeuristics("The weather is nice.");
      expect(hits).toHaveLength(0);
    });

    it("does not double-count 'X will Y by Z' as 'X will Y'", () => {
      const hits = applyHeuristics("Alice will write the spec by Friday.");
      // Should yield 1 hit (the by-Z one), not 2
      const aliceHits = hits.filter((h) => h.owner === "Alice");
      expect(aliceHits.length).toBe(1);
    });
  });

  describe("extractActionItems", () => {
    it("returns heuristic items for a multi-line transcript", async () => {
      const transcript = [
        "Alice will write the spec by Friday.",
        "Bob will fix the build.",
        "TODO: rotate the API key",
      ].join("\n");
      const items = await extractActionItems(transcript);
      expect(items.length).toBeGreaterThanOrEqual(3);
    });

    it("returns empty for empty transcript", async () => {
      const items = await extractActionItems("");
      expect(items).toEqual([]);
    });

    it("filters by minConfidence", async () => {
      const transcript = "Bob will fix the build.";
      const items = await extractActionItems(transcript, { minConfidence: 0.6 });
      // The 0.55-confidence "X will Y" should be filtered out
      expect(items).toHaveLength(0);
    });

    it("respects maxItems cap", async () => {
      const transcript = [
        "Alice will write A by Friday.",
        "Bob will write B by Monday.",
        "TODO: do C",
        "TODO: do D",
      ].join("\n");
      const items = await extractActionItems(transcript, { maxItems: 2 });
      expect(items).toHaveLength(2);
    });

    it("appends LLM items when llm callback supplied", async () => {
      const llmItem: ActionItem = {
        action: "synthesize meeting notes",
        owner: "ai",
        due: null,
        confidence: 0.95,
      };
      const items = await extractActionItems("Alice will demo by Tuesday.", {
        llm: async () => [llmItem],
      });
      expect(items.some((i) => i.confidence === 0.95)).toBe(true);
      expect(items.some((i) => i.owner === "Alice")).toBe(true);
    });

    it("falls back to heuristics if LLM throws", async () => {
      const items = await extractActionItems("Alice will demo by Tuesday.", {
        llm: async () => {
          throw new Error("network down");
        },
      });
      expect(items.some((i) => i.owner === "Alice")).toBe(true);
    });
  });
});

import { describe, expect, it } from "vitest";

import {
  pickStrategies,
  planMultitask,
  slugifyForBranch,
} from "../../src/cli/commands/multitask.js";

describe("multitask", () => {
  describe("slugifyForBranch", () => {
    it("produces a kebab-case branch name", () => {
      const out = slugifyForBranch("Add OAuth to login flow", "verbatim", 0);
      expect(out).toMatch(/^multitask\/add-oauth-to-login-flow-verbatim-0$/);
    });

    it("falls back to 'task' for non-alphanumeric input", () => {
      const out = slugifyForBranch("!!!", "decompose", 1);
      expect(out).toBe("multitask/task-decompose-1");
    });

    it("truncates to first 24 chars", () => {
      const out = slugifyForBranch(
        "The quick brown fox jumps over the lazy dog",
        "minimal",
        2,
      );
      // "The quick brown fox jump" → "the-quick-brown-fox-jump"
      expect(out).toContain("the-quick-brown-fox-jump");
      expect(out).toContain("minimal-2");
    });
  });

  describe("pickStrategies", () => {
    it("picks the requested count", () => {
      const out = pickStrategies(3);
      expect(out).toHaveLength(3);
    });

    it("cycles when count exceeds default pool length", () => {
      const out = pickStrategies(12);
      expect(out).toHaveLength(12);
      // Default pool is 6 strategies; 12 entries means each appears twice
      const counts = new Map<string, number>();
      for (const s of out) counts.set(s, (counts.get(s) ?? 0) + 1);
      for (const c of counts.values()) expect(c).toBe(2);
    });

    it("respects an explicit override", () => {
      const out = pickStrategies(3, ["verbatim"]);
      expect(out).toEqual(["verbatim", "verbatim", "verbatim"]);
    });

    it("returns empty array for empty override", () => {
      const out = pickStrategies(3, []);
      expect(out).toHaveLength(0);
    });
  });

  describe("planMultitask", () => {
    it("produces N variations", () => {
      const plan = planMultitask("Refactor auth", 3);
      expect(plan.variations).toHaveLength(3);
      expect(plan.count).toBe(3);
    });

    it("preserves the base prompt verbatim in the verbatim strategy", () => {
      const plan = planMultitask("Hello world", 1);
      const v0 = plan.variations[0];
      if (v0 === undefined) throw new Error("expected variation 0");
      expect(v0.strategy).toBe("verbatim");
      expect(v0.prompt).toBe("Hello world");
    });

    it("transforms the prompt for non-verbatim strategies", () => {
      const plan = planMultitask("Hello world", 2);
      const v1 = plan.variations[1];
      if (v1 === undefined) throw new Error("expected variation 1");
      expect(v1.strategy).toBe("decompose");
      expect(v1.prompt).toContain("Hello world");
      expect(v1.prompt).not.toBe("Hello world");
    });

    it("declares executesNow: false (honest stub)", () => {
      const plan = planMultitask("anything", 1);
      expect(plan.executesNow).toBe(false);
      expect(plan.nextStepHint).toContain("DOES NOT execute");
    });

    it("throws on empty prompt", () => {
      expect(() => planMultitask("", 3)).toThrow(RangeError);
    });

    it("throws on non-positive count", () => {
      expect(() => planMultitask("x", 0)).toThrow(RangeError);
      expect(() => planMultitask("x", -1)).toThrow(RangeError);
      expect(() => planMultitask("x", 1.5)).toThrow(RangeError);
    });

    it("each variation has a unique branch name", () => {
      const plan = planMultitask("Refactor auth", 6);
      const names = new Set(plan.variations.map((v) => v.suggestedBranchName));
      expect(names.size).toBe(6);
    });
  });
});

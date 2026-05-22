import { describe, expect, it } from "vitest";
import { classifyProvider, getUsageProfile } from "../../src/providers/usage-intelligence.js";

describe("provider usage intelligence", () => {
  it("classifies public, groq, and huggingface as free-tier providers", () => {
    for (const provider of ["public", "groq", "huggingface"]) {
      expect(classifyProvider(provider)).toBe("free");
      expect(getUsageProfile(provider).showCostWarnings).toBe(false);
    }
  });
});

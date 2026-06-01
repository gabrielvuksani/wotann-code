import { describe, expect, it } from "vitest";
import { classifyProvider, getUsageProfile } from "../../src/providers/usage-intelligence.js";

describe("provider usage intelligence", () => {
  it("classifies keyed remote free tiers as free-tier providers", () => {
    for (const provider of ["groq", "cerebras", "huggingface"]) {
      expect(classifyProvider(provider)).toBe("free");
      expect(getUsageProfile(provider).showCostWarnings).toBe(false);
    }
  });

  it("does not advertise anonymous or local providers as usable tiers", () => {
    expect(classifyProvider("public")).toBe("unknown");
    expect(classifyProvider("ollama")).toBe("unknown");
  });

  it("classifies keyed OpenRouter as a pay-per-token API provider", () => {
    expect(classifyProvider("openrouter")).toBe("api");
    expect(getUsageProfile("openrouter").showCostWarnings).toBe(true);
  });
});

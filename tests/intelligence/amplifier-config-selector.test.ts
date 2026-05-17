/**
 * Tests for the amplifier-config-selector — collapses the
 * model-size-classifier + AmplifierConfig wire into one function.
 */

import { describe, it, expect } from "vitest";
import {
  getAmplifierConfigForModel,
  getAmplifierConfigForTier,
} from "../../src/intelligence/amplifier-config-selector.js";

describe("getAmplifierConfigForModel — tier mapping", () => {
  it("tiny tier → mandatoryRetrieval ON + 1.5× reasoning multiplier", () => {
    const c = getAmplifierConfigForModel("gemma-2b");
    expect(c.mandatoryRetrieval).toBe(true);
    expect(c.reasoningBudgetMultiplier).toBe(1.5);
    expect(c.mandatoryPlanning).toBe(true);
    expect(c.forcedVerification).toBe(true);
  });

  it("small tier → mandatoryRetrieval ON + 1.25× reasoning multiplier", () => {
    const c = getAmplifierConfigForModel("qwen2.5-coder:7b");
    expect(c.mandatoryRetrieval).toBe(true);
    expect(c.reasoningBudgetMultiplier).toBe(1.25);
  });

  it("medium tier → mandatoryRetrieval OFF + 1.0× multiplier", () => {
    const c = getAmplifierConfigForModel("yi-9b-chat");
    expect(c.mandatoryRetrieval).toBe(false);
    expect(c.reasoningBudgetMultiplier).toBe(1.0);
  });

  it("large tier → light touch (no retrieval, no extra reasoning)", () => {
    const c = getAmplifierConfigForModel("claude-opus-4-7");
    expect(c.mandatoryRetrieval).toBe(false);
    expect(c.reasoningBudgetMultiplier).toBe(1.0);
  });

  it("unknown tier → conservative default (matches medium)", () => {
    const c = getAmplifierConfigForModel("custom-finetune-2026");
    expect(c.mandatoryRetrieval).toBe(false);
    expect(c.reasoningBudgetMultiplier).toBe(1.0);
  });
});

describe("getAmplifierConfigForModel — monotonicity invariant", () => {
  it("reasoning multiplier shrinks as model size grows", () => {
    const tiny = getAmplifierConfigForModel("gemma-2b").reasoningBudgetMultiplier;
    const small = getAmplifierConfigForModel("qwen-7b").reasoningBudgetMultiplier;
    const medium = getAmplifierConfigForModel("qwen-14b").reasoningBudgetMultiplier;
    const large = getAmplifierConfigForModel("claude-opus-4-7").reasoningBudgetMultiplier;
    expect(tiny).toBeGreaterThanOrEqual(small);
    expect(small).toBeGreaterThanOrEqual(medium);
    expect(medium).toBeGreaterThanOrEqual(large);
  });
});

describe("getAmplifierConfigForModel — Plan-and-Solve preamble", () => {
  it("tiny tier defaults planAndSolve=true (biggest reasoning lift)", () => {
    const c = getAmplifierConfigForModel("gemma-2b");
    expect(c.planAndSolve).toBe(true);
  });

  it("small tier defaults planAndSolve=true (still strong lift)", () => {
    const c = getAmplifierConfigForModel("qwen2.5-coder:7b");
    expect(c.planAndSolve).toBe(true);
  });

  it("medium tier defaults planAndSolve=false (already plans internally)", () => {
    const c = getAmplifierConfigForModel("yi-9b-chat");
    expect(c.planAndSolve).toBe(false);
  });

  it("large tier defaults planAndSolve=false (light touch)", () => {
    const c = getAmplifierConfigForModel("claude-opus-4-7");
    expect(c.planAndSolve).toBe(false);
  });

  it("unknown tier defaults planAndSolve=false (conservative)", () => {
    const c = getAmplifierConfigForModel("custom-finetune-2026");
    expect(c.planAndSolve).toBe(false);
  });

  it("monotonic: planAndSolve only on for tiny + small", () => {
    expect(getAmplifierConfigForModel("gemma-2b").planAndSolve).toBe(true);
    expect(getAmplifierConfigForModel("qwen-7b").planAndSolve).toBe(true);
    expect(getAmplifierConfigForModel("qwen-14b").planAndSolve).toBe(false);
    expect(getAmplifierConfigForModel("claude-opus-4-7").planAndSolve).toBe(false);
  });
});

describe("IntelligenceAmplifier — Plan-and-Solve preamble", () => {
  it("injects Plan-and-Solve text when planAndSolve=true", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const amp = IntelligenceAmplifier.forModel("gemma-2b");
    const result = amp.amplify(
      "Solve: if a train leaves at 3pm at 60mph and another at 5pm at 80mph, when do they meet?",
    );
    expect(result.amplified).toMatch(/understand the problem and devise a plan/i);
    expect(result.amplified).toMatch(/step by step/i);
  });

  it("omits Plan-and-Solve text when planAndSolve=false (large tier)", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const amp = IntelligenceAmplifier.forModel("claude-opus-4-7");
    const result = amp.amplify(
      "Solve: if a train leaves at 3pm at 60mph and another at 5pm at 80mph, when do they meet?",
    );
    expect(result.amplified).not.toMatch(/understand the problem and devise a plan/i);
  });

  it("overrides flip planAndSolve on for a large model when caller asks", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const amp = IntelligenceAmplifier.forModel("claude-opus-4-7", { planAndSolve: true });
    // Must be ≥50 chars so classifyComplexity doesn't classify as
    // trivial (which short-circuits the preamble entirely).
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    expect(result.amplified).toMatch(/understand the problem and devise a plan/i);
  });
});

describe("getAmplifierConfigForModel — overrides", () => {
  it("caller overrides win over tier defaults", () => {
    const c = getAmplifierConfigForModel("gemma-2b", { mandatoryRetrieval: false });
    expect(c.mandatoryRetrieval).toBe(false);
    // Other tier defaults preserved
    expect(c.reasoningBudgetMultiplier).toBe(1.5);
  });

  it("partial overrides merge cleanly", () => {
    const c = getAmplifierConfigForModel("claude-opus-4-7", {
      mandatoryRetrieval: true,
      reasoningBudgetMultiplier: 2.0,
    });
    expect(c.mandatoryRetrieval).toBe(true);
    expect(c.reasoningBudgetMultiplier).toBe(2.0);
    expect(c.forcedVerification).toBe(true); // tier default preserved
  });
});

describe("getAmplifierConfigForTier", () => {
  it("returns the same base config the model lookup uses", () => {
    const fromTier = getAmplifierConfigForTier("small");
    const fromModel = getAmplifierConfigForModel("qwen-7b");
    expect(fromTier.mandatoryRetrieval).toBe(fromModel.mandatoryRetrieval);
    expect(fromTier.reasoningBudgetMultiplier).toBe(fromModel.reasoningBudgetMultiplier);
  });

  it("returned base config is frozen (no in-place mutation)", () => {
    const c = getAmplifierConfigForTier("tiny");
    expect(Object.isFrozen(c)).toBe(true);
  });
});

describe("integration with IntelligenceAmplifier", () => {
  it("can drive the amplifier directly without manual config build", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const config = getAmplifierConfigForModel("gemma-2b");
    const amp = new IntelligenceAmplifier(config);
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    // Tiny-tier preamble should fire mandatoryRetrieval before planning.
    expect(result.amplified).toContain("BEFORE planning or coding, retrieve relevant context");
    expect(result.amplified).toContain("BEFORE writing any code");
  });
});

describe("IntelligenceAmplifier.forModel — one-call factory", () => {
  it("collapses the two-step lookup into a single call", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const amp = IntelligenceAmplifier.forModel("qwen2.5-coder:7b");
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    // Small-tier preamble fires mandatoryRetrieval before planning.
    expect(result.amplified).toMatch(/BEFORE planning or coding, retrieve relevant context/);
  });

  it("honours caller overrides over tier defaults", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    // claude-opus-4-7 is large-tier (mandatoryRetrieval: false by
    // default) — override flips it on.
    const amp = IntelligenceAmplifier.forModel("claude-opus-4-7", {
      mandatoryRetrieval: true,
    });
    const result = amp.amplify(
      "Refactor the authentication system across multiple files to use the new OAuth provider",
    );
    expect(result.amplified).toMatch(/BEFORE planning or coding, retrieve relevant context/);
  });

  it("produces a plain IntelligenceAmplifier instance", async () => {
    const { IntelligenceAmplifier } = await import("../../src/intelligence/amplifier.js");
    const amp = IntelligenceAmplifier.forModel("gemma-2b");
    expect(amp).toBeInstanceOf(IntelligenceAmplifier);
  });
});

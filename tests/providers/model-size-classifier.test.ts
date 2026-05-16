/**
 * Tests for the model-size classifier + amplifier profile picker.
 *
 * Coverage:
 *   - Param-count extraction across spelling variants (7b, 7B, -4b-,
 *     :13B, /8b/, mini, nano, small).
 *   - Frontier-name recognition (claude-*, gpt-5, o1-, gemini-2).
 *   - Tier boundaries — verifies the 3 / 8 / 30 cutoffs.
 *   - Amplifier profile shape — profile fields scale monotonically.
 *   - Honest "unknown" fallback for ambiguous names.
 */

import { describe, it, expect } from "vitest";
import {
  classifyModelSize,
  extractParamCountBillions,
  getAmplifierProfile,
  isSmallModel,
} from "../../src/providers/model-size-classifier.js";

describe("extractParamCountBillions", () => {
  it("extracts 7B from 'qwen2.5-coder:7b'", () => {
    expect(extractParamCountBillions("qwen2.5-coder:7b")).toBe(7);
  });

  it("extracts 32 from 'qwen2.5-coder-32b-instruct'", () => {
    expect(extractParamCountBillions("qwen2.5-coder-32b-instruct")).toBe(32);
  });

  it("extracts 4 from 'Gemma-3-4B-it' (case-insensitive)", () => {
    expect(extractParamCountBillions("Gemma-3-4B-it")).toBe(4);
  });

  it("extracts 70 from 'meta/llama-3.1-70b-instruct'", () => {
    expect(extractParamCountBillions("meta/llama-3.1-70b-instruct")).toBe(70);
  });

  it("extracts decimal sizes like 1.5B", () => {
    expect(extractParamCountBillions("qwen2.5-1.5b-instruct")).toBe(1.5);
  });

  it("returns 4 for 'phi-4-mini' (named-size fallback)", () => {
    expect(extractParamCountBillions("phi-4-mini")).toBe(4);
  });

  it("returns 7 for a generic 'small' tag", () => {
    expect(extractParamCountBillions("acme-model-small")).toBe(7);
  });

  it("rejects accidental matches inside dates ('2024')", () => {
    // 2024 doesn't have a trailing 'b' so the regex misses it.
    expect(extractParamCountBillions("model-released-2024-12-01")).toBeNull();
  });

  it("returns null on empty input", () => {
    expect(extractParamCountBillions("")).toBeNull();
  });

  it("returns null when no size token + no named fallback", () => {
    expect(extractParamCountBillions("just-a-name")).toBeNull();
  });
});

describe("classifyModelSize — tier boundaries", () => {
  it("classifies 2B as tiny", () => {
    expect(classifyModelSize("gemma-2b-it").tier).toBe("tiny");
  });

  it("classifies 3B (boundary, inclusive of small) as small", () => {
    expect(classifyModelSize("qwen-3b-instruct").tier).toBe("small");
  });

  it("classifies 7B as small", () => {
    expect(classifyModelSize("qwen2.5-coder:7b").tier).toBe("small");
  });

  it("classifies 8B (top of small range, inclusive) as small", () => {
    expect(classifyModelSize("meta-llama-3.1-8b").tier).toBe("small");
  });

  it("classifies 9B as medium (just above small)", () => {
    expect(classifyModelSize("yi-9b-chat").tier).toBe("medium");
  });

  it("classifies 14B as medium", () => {
    expect(classifyModelSize("qwen-14b-chat").tier).toBe("medium");
  });

  it("classifies 30B (boundary, top of medium) as medium", () => {
    expect(classifyModelSize("model-30b").tier).toBe("medium");
  });

  it("classifies 70B as large", () => {
    expect(classifyModelSize("llama-3.1-70b-instruct").tier).toBe("large");
  });

  it("classifies frontier names as large even without size hint", () => {
    expect(classifyModelSize("claude-opus-4-7").tier).toBe("large");
    expect(classifyModelSize("claude-sonnet-4-7").tier).toBe("large");
    expect(classifyModelSize("gpt-5.4").tier).toBe("large");
    expect(classifyModelSize("o1-pro").tier).toBe("large");
    expect(classifyModelSize("gemini-2.5-pro").tier).toBe("large");
  });

  it("falls back to 'unknown' for names with no size + no frontier match", () => {
    const r = classifyModelSize("custom-finetune-2026");
    expect(r.tier).toBe("unknown");
    expect(r.paramsB).toBeNull();
  });
});

describe("getAmplifierProfile", () => {
  it("tiny tier turns every amplifier to max", () => {
    const p = getAmplifierProfile("gemma-2b");
    expect(p.tier).toBe("tiny");
    expect(p.reasoningBudgetMultiplier).toBeGreaterThanOrEqual(1.5);
    expect(p.verifierSamplingRate).toBe(1.0);
    expect(p.toolRetryBudget).toBe(3);
    expect(p.eagerInputSanitize).toBe(true);
    expect(p.toolOutputCharLimit).toBeLessThanOrEqual(4_000);
  });

  it("small tier sits between tiny and medium", () => {
    const p = getAmplifierProfile("qwen2.5-7b");
    expect(p.tier).toBe("small");
    expect(p.reasoningBudgetMultiplier).toBeGreaterThan(1.0);
    expect(p.verifierSamplingRate).toBeGreaterThan(0.5);
    expect(p.toolRetryBudget).toBe(2);
    expect(p.eagerInputSanitize).toBe(true);
  });

  it("large tier turns amplifiers DOWN", () => {
    const p = getAmplifierProfile("claude-opus-4-7");
    expect(p.tier).toBe("large");
    expect(p.reasoningBudgetMultiplier).toBe(1.0);
    expect(p.verifierSamplingRate).toBeLessThanOrEqual(0.3);
    expect(p.toolRetryBudget).toBe(1);
    expect(p.eagerInputSanitize).toBe(false);
    expect(p.toolOutputCharLimit).toBeGreaterThanOrEqual(32_000);
  });

  it("monotonicity across tiers — verifier sampling shrinks as size grows", () => {
    const tiny = getAmplifierProfile("gemma-2b").verifierSamplingRate;
    const small = getAmplifierProfile("qwen-7b").verifierSamplingRate;
    const medium = getAmplifierProfile("qwen-14b").verifierSamplingRate;
    const large = getAmplifierProfile("claude-opus-4-7").verifierSamplingRate;
    expect(tiny).toBeGreaterThanOrEqual(small);
    expect(small).toBeGreaterThanOrEqual(medium);
    expect(medium).toBeGreaterThanOrEqual(large);
  });

  it("returned profiles are frozen (immutable)", () => {
    const p = getAmplifierProfile("qwen-7b");
    expect(Object.isFrozen(p)).toBe(true);
  });
});

describe("isSmallModel", () => {
  it("returns true for 4B / 7B / 8B Ollama-style names", () => {
    expect(isSmallModel("gemma-3-4b")).toBe(true);
    expect(isSmallModel("qwen2.5-coder:7b")).toBe(true);
    expect(isSmallModel("llama-3.1-8b")).toBe(true);
  });

  it("returns false for medium and large models", () => {
    expect(isSmallModel("qwen-14b")).toBe(false);
    expect(isSmallModel("llama-3.1-70b")).toBe(false);
    expect(isSmallModel("claude-opus-4-7")).toBe(false);
  });

  it("returns true for tiny models (covers them under the small umbrella)", () => {
    expect(isSmallModel("gemma-2b")).toBe(true);
  });

  it("returns false for unknown-size models", () => {
    expect(isSmallModel("custom-finetune-2026")).toBe(false);
  });
});

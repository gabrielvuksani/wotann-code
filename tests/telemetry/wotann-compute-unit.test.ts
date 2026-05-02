import { describe, expect, it } from "vitest";

import {
  computeWcu,
  computeWcuBreakdown,
  DEFAULT_TIER_MULTIPLIERS,
  DEFAULT_WCU_WEIGHTS,
  validateWcuInputs,
  type WcuInputs,
  type WcuWeights,
} from "../../src/telemetry/wotann-compute-unit.js";

const SAMPLE: WcuInputs = Object.freeze({
  inputTokens: 10_000,
  outputTokens: 2_000,
  toolCalls: 8,
  wallClockMs: 90_000,
  modelTier: "sonnet",
});

describe("wotann-compute-unit", () => {
  describe("DEFAULT_WCU_WEIGHTS", () => {
    it("is frozen", () => {
      expect(Object.isFrozen(DEFAULT_WCU_WEIGHTS)).toBe(true);
    });

    it("has positive weights", () => {
      expect(DEFAULT_WCU_WEIGHTS.inputPerWcu).toBeGreaterThan(0);
      expect(DEFAULT_WCU_WEIGHTS.outputPerWcu).toBeGreaterThan(0);
      expect(DEFAULT_WCU_WEIGHTS.toolPerWcu).toBeGreaterThan(0);
      expect(DEFAULT_WCU_WEIGHTS.wallClockMsPerWcu).toBeGreaterThan(0);
    });
  });

  describe("DEFAULT_TIER_MULTIPLIERS", () => {
    it("has opus > sonnet > haiku > local", () => {
      expect(DEFAULT_TIER_MULTIPLIERS.opus).toBeGreaterThan(DEFAULT_TIER_MULTIPLIERS.sonnet);
      expect(DEFAULT_TIER_MULTIPLIERS.sonnet).toBeGreaterThan(DEFAULT_TIER_MULTIPLIERS.haiku);
      expect(DEFAULT_TIER_MULTIPLIERS.haiku).toBeGreaterThan(DEFAULT_TIER_MULTIPLIERS.local);
    });
  });

  describe("validateWcuInputs", () => {
    it("returns null on valid inputs", () => {
      expect(validateWcuInputs(SAMPLE)).toBeNull();
    });

    it("rejects negative tokens", () => {
      expect(validateWcuInputs({ ...SAMPLE, inputTokens: -1 })).toContain("inputTokens");
    });

    it("rejects unknown tier", () => {
      // Cast for test-only invalid input
      const bad = { ...SAMPLE, modelTier: "fictional" as never };
      expect(validateWcuInputs(bad)).toContain("unknown modelTier");
    });
  });

  describe("computeWcu", () => {
    it("returns a fractional WCU for the sample run", () => {
      // expected (sonnet, mult=1.0):
      //   10000/1000 + 2000/500 + 8/5 + 90000/60000
      // = 10 + 4 + 1.6 + 1.5 = 17.1
      const out = computeWcu(SAMPLE);
      expect(out).toBeCloseTo(17.1, 5);
    });

    it("doubles+ for opus vs sonnet", () => {
      const sonnetVal = computeWcu(SAMPLE);
      const opusVal = computeWcu({ ...SAMPLE, modelTier: "opus" });
      expect(opusVal).toBeCloseTo(sonnetVal * 2.5, 5);
    });

    it("halves for haiku vs sonnet", () => {
      const sonnetVal = computeWcu(SAMPLE);
      const haikuVal = computeWcu({ ...SAMPLE, modelTier: "haiku" });
      expect(haikuVal).toBeCloseTo(sonnetVal * 0.5, 5);
    });

    it("returns 0 for an empty run", () => {
      const empty: WcuInputs = {
        inputTokens: 0,
        outputTokens: 0,
        toolCalls: 0,
        wallClockMs: 0,
        modelTier: "sonnet",
      };
      expect(computeWcu(empty)).toBe(0);
    });

    it("throws on negative tokens", () => {
      expect(() => computeWcu({ ...SAMPLE, inputTokens: -1 })).toThrow(RangeError);
    });

    it("throws on non-positive weights", () => {
      const badWeights: WcuWeights = { ...DEFAULT_WCU_WEIGHTS, inputPerWcu: 0 };
      expect(() => computeWcu(SAMPLE, badWeights)).toThrow(RangeError);
    });

    it("respects custom weights", () => {
      const heavyInput: WcuWeights = { ...DEFAULT_WCU_WEIGHTS, inputPerWcu: 500 };
      // Now input contributes 10000/500 = 20 instead of 10
      const out = computeWcu(SAMPLE, heavyInput);
      // 20 + 4 + 1.6 + 1.5 = 27.1
      expect(out).toBeCloseTo(27.1, 5);
    });
  });

  describe("computeWcuBreakdown", () => {
    it("breakdown total matches computeWcu total", () => {
      const total = computeWcu(SAMPLE);
      const bd = computeWcuBreakdown(SAMPLE);
      expect(bd.total).toBeCloseTo(total, 5);
    });

    it("breakdown components sum to total", () => {
      const bd = computeWcuBreakdown(SAMPLE);
      expect(bd.input + bd.output + bd.tool + bd.wallClock).toBeCloseTo(bd.total, 5);
    });

    it("returns frozen object", () => {
      const bd = computeWcuBreakdown(SAMPLE);
      expect(Object.isFrozen(bd)).toBe(true);
    });
  });
});

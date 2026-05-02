import { describe, expect, it } from "vitest";

import {
  DEFAULT_PERSISTENCE_POLICY,
  escalateContext,
  isValidPolicy,
  nextStrategy,
  reframePrompt,
  type LastTaskAttempt,
  type PersistencePolicy,
} from "../../src/orchestration/persistence-policy.js";

const SAMPLE_TASK: LastTaskAttempt = Object.freeze({
  prompt: "Refactor the auth module to remove the global token.",
  error: "TypeError: Cannot read properties of undefined (reading 'token')",
  contextTokens: 8000,
});

describe("persistence-policy", () => {
  describe("DEFAULT_PERSISTENCE_POLICY", () => {
    it("uses 3 reframes by default", () => {
      expect(DEFAULT_PERSISTENCE_POLICY.maxReframes).toBe(3);
      expect(DEFAULT_PERSISTENCE_POLICY.escalateContext).toBe(true);
      expect(DEFAULT_PERSISTENCE_POLICY.contextScalePerReframe).toBe(1.5);
    });

    it("is frozen and immutable", () => {
      expect(Object.isFrozen(DEFAULT_PERSISTENCE_POLICY)).toBe(true);
    });
  });

  describe("isValidPolicy", () => {
    it("accepts the default policy", () => {
      expect(isValidPolicy(DEFAULT_PERSISTENCE_POLICY)).toBe(true);
    });

    it("rejects negative maxReframes", () => {
      const bad: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, maxReframes: -1 };
      expect(isValidPolicy(bad)).toBe(false);
    });

    it("rejects zero contextScalePerReframe", () => {
      const bad: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, contextScalePerReframe: 0 };
      expect(isValidPolicy(bad)).toBe(false);
    });

    it("rejects non-finite values", () => {
      const bad: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, maxReframes: Infinity };
      expect(isValidPolicy(bad)).toBe(false);
    });
  });

  describe("reframePrompt", () => {
    it("includes the prior error in the reframed prompt", () => {
      const out = reframePrompt(SAMPLE_TASK, 1);
      expect(out).toContain("TypeError: Cannot read properties of undefined");
      expect(out).toContain("Refactor the auth module");
    });

    it("labels the attempt number", () => {
      const out = reframePrompt(SAMPLE_TASK, 2);
      expect(out).toContain("Retry attempt 2");
    });
  });

  describe("escalateContext", () => {
    it("returns base tokens when escalation disabled", () => {
      const policy: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, escalateContext: false };
      expect(escalateContext(8000, policy, 3)).toBe(8000);
    });

    it("scales by 1.5^reframeIndex when enabled", () => {
      // 8000 * 1.5^2 = 18000
      expect(escalateContext(8000, DEFAULT_PERSISTENCE_POLICY, 2)).toBe(18000);
    });

    it("returns the base on reframeIndex 0", () => {
      expect(escalateContext(8000, DEFAULT_PERSISTENCE_POLICY, 0)).toBe(8000);
    });
  });

  describe("nextStrategy", () => {
    it("returns continue on first failure", () => {
      const out = nextStrategy(1, SAMPLE_TASK);
      expect(out.giveUp).toBe(false);
      if (!out.giveUp) {
        expect(out.reframeIndex).toBe(1);
        expect(out.reframedPrompt).toContain("Retry attempt 1");
        expect(out.escalatedContext).toBe(12000); // 8000 * 1.5
      }
    });

    it("returns continue on third failure (still within max)", () => {
      const out = nextStrategy(3, SAMPLE_TASK);
      expect(out.giveUp).toBe(false);
    });

    it("gives up on fourth failure (exceeds max)", () => {
      const out = nextStrategy(4, SAMPLE_TASK);
      expect(out.giveUp).toBe(true);
      if (out.giveUp) {
        expect(out.reason).toBe("max-reframes-exceeded");
        expect(out.attemptedReframes).toBe(4);
      }
    });

    it("respects custom maxReframes", () => {
      const policy: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, maxReframes: 1 };
      const out = nextStrategy(2, SAMPLE_TASK, policy);
      expect(out.giveUp).toBe(true);
    });

    it("gives up on invalid policy", () => {
      const bad: PersistencePolicy = { ...DEFAULT_PERSISTENCE_POLICY, maxReframes: -5 };
      const out = nextStrategy(1, SAMPLE_TASK, bad);
      expect(out.giveUp).toBe(true);
      if (out.giveUp) {
        expect(out.reason).toBe("invalid-policy");
      }
    });

    it("escalates context monotonically across reframes", () => {
      const r1 = nextStrategy(1, SAMPLE_TASK);
      const r2 = nextStrategy(2, SAMPLE_TASK);
      const r3 = nextStrategy(3, SAMPLE_TASK);
      if (!r1.giveUp && !r2.giveUp && !r3.giveUp) {
        expect(r1.escalatedContext).toBeLessThan(r2.escalatedContext);
        expect(r2.escalatedContext).toBeLessThan(r3.escalatedContext);
      }
    });

    it("does not mutate inputs", () => {
      const before = { ...SAMPLE_TASK };
      nextStrategy(1, SAMPLE_TASK);
      expect(SAMPLE_TASK).toEqual(before);
    });
  });
});

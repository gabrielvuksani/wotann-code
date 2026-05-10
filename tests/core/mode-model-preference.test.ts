import { describe, expect, it } from "vitest";
import {
  DEFAULT_PREFERENCES,
  actTierFor,
  customizePreferences,
  elevateForVision,
  getModelPreference,
} from "../../src/core/mode-model-preference.js";
import type { WotannMode } from "../../src/core/mode-cycling.js";

describe("mode-model-preference", () => {
  describe("DEFAULT_PREFERENCES", () => {
    it("freezes the default record", () => {
      expect(Object.isFrozen(DEFAULT_PREFERENCES)).toBe(true);
    });

    it("uses reasoning tier for plan/review/exploit", () => {
      expect(DEFAULT_PREFERENCES.plan.tier).toBe("reasoning");
      expect(DEFAULT_PREFERENCES.review.tier).toBe("reasoning");
      expect(DEFAULT_PREFERENCES.exploit.tier).toBe("reasoning");
    });

    it("uses fast tier for autonomous (long-loop cost optimization)", () => {
      expect(DEFAULT_PREFERENCES.autonomous.tier).toBe("fast");
    });

    it("uses balanced tier for default/acceptEdits/auto/focus", () => {
      expect(DEFAULT_PREFERENCES.default.tier).toBe("balanced");
      expect(DEFAULT_PREFERENCES.acceptEdits.tier).toBe("balanced");
      expect(DEFAULT_PREFERENCES.auto.tier).toBe("balanced");
      expect(DEFAULT_PREFERENCES.focus.tier).toBe("balanced");
    });
  });

  describe("getModelPreference", () => {
    it("returns the matching preference for known modes", () => {
      expect(getModelPreference("plan").tier).toBe("reasoning");
      expect(getModelPreference("autonomous").tier).toBe("fast");
    });

    it("falls back to balanced for unknown modes", () => {
      const r = getModelPreference("nonexistent" as WotannMode);
      expect(r.tier).toBe("balanced");
      expect(r.rationale).toMatch(/unknown/);
    });

    it("accepts a custom preferences override", () => {
      const custom = customizePreferences({
        plan: { mode: "plan", tier: "fast", rationale: "test override" },
      });
      expect(getModelPreference("plan", custom).tier).toBe("fast");
    });
  });

  describe("customizePreferences", () => {
    it("merges overrides on top of defaults", () => {
      const c = customizePreferences({
        autonomous: { mode: "autonomous", tier: "reasoning", rationale: "deep loops only" },
      });
      expect(c.autonomous.tier).toBe("reasoning");
      // Other modes unchanged
      expect(c.plan.tier).toBe("reasoning");
      expect(c.default.tier).toBe("balanced");
    });

    it("returns a frozen record", () => {
      const c = customizePreferences({});
      expect(Object.isFrozen(c)).toBe(true);
    });

    it("does not mutate DEFAULT_PREFERENCES", () => {
      const before = DEFAULT_PREFERENCES.plan.tier;
      customizePreferences({ plan: { mode: "plan", tier: "fast", rationale: "x" } });
      expect(DEFAULT_PREFERENCES.plan.tier).toBe(before);
    });
  });

  describe("elevateForVision", () => {
    it("upgrades non-vision tiers to vision", () => {
      const p = getModelPreference("default");
      const elevated = elevateForVision(p);
      expect(elevated.tier).toBe("vision");
      expect(elevated.rationale).toMatch(/vision input present/);
    });

    it("returns the input unchanged when already vision-tier", () => {
      const visionPref = { mode: "default" as const, tier: "vision" as const, rationale: "x" };
      const r = elevateForVision(visionPref);
      expect(r).toBe(visionPref);
    });
  });

  describe("actTierFor", () => {
    it("returns fast for plan→act transition", () => {
      const r = actTierFor("plan");
      expect(r.tier).toBe("fast");
      expect(r.rationale).toMatch(/ACT phase/);
    });

    it("returns the mode's default preference for non-plan modes", () => {
      expect(actTierFor("autonomous").tier).toBe("fast");
      expect(actTierFor("default").tier).toBe("balanced");
      expect(actTierFor("review").tier).toBe("reasoning");
    });
  });
});

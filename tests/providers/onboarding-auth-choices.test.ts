/**
 * onboarding-auth-choices — provider-agnostic auth list for the
 * first-run OnboardingTour.
 *
 * Directive (user, 2026-05-18): "Fuck automatically recognizing
 * people's subscriptions on device — follow the standardized way our
 * competitors do." Standardized auth = API key env var or explicit
 * `wotann login`. PROVIDER_DEFAULTS encodes this cleanly: real
 * API-key providers carry `envKeys: ["X_API_KEY"]`; the on-device
 * subscription pseudo-providers carry `envKeys: []`. So the tour's
 * auth choices are exactly the registry entries with envKeys — no
 * hardcoded vendor list, no subscription auto-detect surface.
 */

import { describe, expect, it } from "vitest";
import { buildOnboardingAuthChoices } from "../../src/providers/onboarding-auth-choices.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";

describe("buildOnboardingAuthChoices", () => {
  it("includes real API-key providers with an env-var hint", () => {
    const choices = buildOnboardingAuthChoices();
    const anthropic = choices.find((c) => c.id === "anthropic");
    expect(anthropic).toBeDefined();
    expect(anthropic?.label).toBe("Anthropic");
    expect(anthropic?.hint).toContain("ANTHROPIC_API_KEY");
    expect(anthropic?.hint).toMatch(/wotann login/i);
  });

  it("EXCLUDES subscription pseudo-providers (envKeys: []) — no on-device detect", () => {
    const choices = buildOnboardingAuthChoices();
    const ids = choices.map((c) => c.id);
    // Every PROVIDER_DEFAULTS entry with an empty envKeys list (the
    // subscription / auto-detect cesspool) must be absent.
    for (const [id, def] of Object.entries(PROVIDER_DEFAULTS)) {
      if (def.envKeys.length === 0) {
        expect(ids).not.toContain(id);
      }
    }
    // Spot-check the named offenders the user called out.
    expect(ids).not.toContain("codex");
  });

  it("excludes disabled local and anonymous compatibility aliases", () => {
    const ids = buildOnboardingAuthChoices().map((choice) => choice.id);
    expect(ids).not.toContain("ollama");
    expect(ids).not.toContain("public");
    expect(ids).not.toContain("free");
  });

  it("is derived from the registry (every choice maps to a real PROVIDER_DEFAULTS id with envKeys)", () => {
    const choices = buildOnboardingAuthChoices();
    expect(choices.length).toBeGreaterThan(0);
    for (const c of choices) {
      const def = PROVIDER_DEFAULTS[c.id];
      expect(def).toBeDefined();
      expect(def?.envKeys.length).toBeGreaterThan(0);
      expect(c.label).toBe(def?.label);
      expect(typeof c.hint).toBe("string");
      expect(c.hint.length).toBeGreaterThan(0);
    }
  });

  it("returns a stable, immutable, deduped list", () => {
    const a = buildOnboardingAuthChoices();
    const b = buildOnboardingAuthChoices();
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id));
    expect(new Set(a.map((c) => c.id)).size).toBe(a.length);
    expect(Object.isFrozen(a)).toBe(true);
  });
});

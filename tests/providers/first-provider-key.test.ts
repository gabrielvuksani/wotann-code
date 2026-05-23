/**
 * Tests for the `firstProviderKey()` helper introduced in commit
 * 0b159042 ("fix(release+vendor): unbreak SEA build + 4 vendor-bias
 * purges"). The helper centralizes the "what's the canonical first
 * provider when nothing else is configured" decision so we don't
 * carry inline `?? "ollama"` / `?? "anthropic"` literal fallbacks
 * scattered across the codebase.
 *
 * Behavior contract:
 *   - Returns the FIRST key in `PROVIDER_DEFAULTS` (insertion order).
 *   - Throws (rather than carrying a vendor literal) if the registry
 *     is ever empty — that's an invariant violation, not a runtime
 *     condition we degrade silently for.
 */
import { describe, it, expect } from "vitest";

import {
  PROVIDER_DEFAULTS,
  firstProviderKey,
  getProviderDefaults,
} from "../../src/providers/model-defaults.js";

describe("firstProviderKey()", () => {
  it("returns a string", () => {
    expect(typeof firstProviderKey()).toBe("string");
  });

  it("returns a key that exists in PROVIDER_DEFAULTS", () => {
    const key = firstProviderKey();
    expect(PROVIDER_DEFAULTS).toHaveProperty(key);
  });

  it("returns the FIRST key by insertion order (not alphabetical)", () => {
    const directFirst = Object.keys(PROVIDER_DEFAULTS)[0];
    expect(firstProviderKey()).toBe(directFirst);
  });

  it("resolves to a provider whose defaults are valid", () => {
    const key = firstProviderKey();
    const defaults = getProviderDefaults(key);
    expect(defaults).toBeDefined();
    expect(typeof defaults.defaultModel).toBe("string");
    expect(defaults.defaultModel.length).toBeGreaterThan(0);
    expect(typeof defaults.workerModel).toBe("string");
    expect(typeof defaults.oracleModel).toBe("string");
    expect(typeof defaults.label).toBe("string");
  });

  it("uses the first provider as getProviderDefaults fallback for empty or unknown providers", () => {
    const fallback = PROVIDER_DEFAULTS[firstProviderKey()];
    expect(getProviderDefaults(undefined)).toBe(fallback);
    expect(getProviderDefaults(null)).toBe(fallback);
    expect(getProviderDefaults("not-a-provider")).toBe(fallback);
  });

  it("is deterministic — repeated calls return the same key", () => {
    const a = firstProviderKey();
    const b = firstProviderKey();
    const c = firstProviderKey();
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("returns a key with the same case as PROVIDER_DEFAULTS (no case mangling)", () => {
    const key = firstProviderKey();
    expect(key).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(Object.keys(PROVIDER_DEFAULTS)).toContain(key);
  });

  it("registry has more than one entry — sanity check the invariant assertion is non-trivial", () => {
    // If PROVIDER_DEFAULTS had only one entry, the helper would still
    // return it. We're not testing the throw path because the registry
    // is `as const` with 20+ entries declared at module load — empty
    // is unreachable in practice. This assertion documents that
    // expectation so a future refactor that drops entries below 1 will
    // surface here loudly rather than silently breaking the helper.
    expect(Object.keys(PROVIDER_DEFAULTS).length).toBeGreaterThanOrEqual(20);
  });

  it("does NOT return a vendor-biased literal — the helper exists to avoid that exact pattern", () => {
    // Sanity check: the registry's first key must be SOME provider name,
    // but the helper must derive it from the registry, never carry a
    // string literal. We re-derive and compare.
    const directKeys = Object.keys(PROVIDER_DEFAULTS);
    expect(firstProviderKey()).toBe(directKeys[0]);
    // Also: the registry must have ALL provider keys it claims to have.
    // If a future commit accidentally truncates the registry below 1
    // entry, firstProviderKey() will throw — that's intentional.
    expect(directKeys.length).toBeGreaterThan(0);
  });
});

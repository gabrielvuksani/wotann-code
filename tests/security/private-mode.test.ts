import { describe, it, expect } from "vitest";

import {
  validatePrivateMode,
  defaultPrivateMode,
  KNOWN_CLOUD_PROVIDERS,
  KNOWN_LOCAL_PROVIDERS,
} from "../../src/security/private-mode.js";

describe("private-mode", () => {
  it("has cloud providers but no local-inference allowlist", () => {
    expect(KNOWN_CLOUD_PROVIDERS.length).toBeGreaterThan(0);
    expect(KNOWN_LOCAL_PROVIDERS).toEqual([]);
    for (const c of KNOWN_CLOUD_PROVIDERS) {
      expect(KNOWN_LOCAL_PROVIDERS).not.toContain(c);
    }
  });

  it("validatePrivateMode rejects disabled local providers", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: ["ollama:llama3.1", "lmstudio:phi"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toContain("disabled in the WOTANN trust layer");
  });

  it("validatePrivateMode flags a cloud provider as a violation", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: ["anthropic:claude-sonnet"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("anthropic:claude-sonnet");
    expect(result.violations[0]).toContain("cloud");
  });

  it("strips the model suffix when matching against allowlists", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: ["openai:gpt-4o-mini"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("openai:gpt-4o-mini");
  });

  it("assertNoOutbound=false still rejects disabled local providers", () => {
    const result = validatePrivateMode({
      mode: { localOnlyProviders: [], assertNoOutbound: false },
      activeProviders: ["ollama:llama3.1"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("disabled in the WOTANN trust layer");
  });

  it("disabled local providers cannot be re-allowed by a custom policy", () => {
    const result = validatePrivateMode({
      mode: { localOnlyProviders: ["ollama"], assertNoOutbound: true },
      activeProviders: ["lmstudio:phi"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("disabled in the WOTANN trust layer");
  });

  it("returns frozen results so callers can't mutate violations", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: [],
      cloudProviders: [],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.violations)).toBe(true);
  });

  it("reports multiple violations for multiple cloud providers", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: ["openai:gpt-4o", "anthropic:claude", "groq:llama"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.violations.length).toBe(3);
  });
});

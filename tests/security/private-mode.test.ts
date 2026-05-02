import { describe, it, expect } from "vitest";

import {
  validatePrivateMode,
  defaultPrivateMode,
  KNOWN_CLOUD_PROVIDERS,
  KNOWN_LOCAL_PROVIDERS,
} from "../../src/security/private-mode.js";

describe("private-mode", () => {
  it("known cloud and local sets are non-empty and disjoint", () => {
    expect(KNOWN_CLOUD_PROVIDERS.length).toBeGreaterThan(0);
    expect(KNOWN_LOCAL_PROVIDERS.length).toBeGreaterThan(0);
    for (const c of KNOWN_CLOUD_PROVIDERS) {
      expect(KNOWN_LOCAL_PROVIDERS).not.toContain(c);
    }
  });

  it("validatePrivateMode accepts an all-local provider list", () => {
    const result = validatePrivateMode({
      mode: defaultPrivateMode(),
      activeProviders: ["ollama:llama3.1", "lmstudio:phi"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(true);
    expect(result.violations.length).toBe(0);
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

  it("assertNoOutbound=false skips the strict allowlist check", () => {
    const result = validatePrivateMode({
      mode: { localOnlyProviders: [], assertNoOutbound: false },
      activeProviders: ["ollama:llama3.1"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    // Not in the cloud list and assertNoOutbound is off — no violations.
    expect(result.ok).toBe(true);
  });

  it("assertNoOutbound=true rejects providers not on the allowlist", () => {
    const result = validatePrivateMode({
      mode: { localOnlyProviders: ["ollama"], assertNoOutbound: true },
      activeProviders: ["lmstudio:phi"],
      cloudProviders: [...KNOWN_CLOUD_PROVIDERS],
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain("not in localOnlyProviders");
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

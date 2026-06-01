/**
 * Tests for src/providers/preset-library.ts (Port C — cc-switch port).
 *
 * Verifies:
 *   - listPresets returns >= 15 entries (acceptance threshold)
 *   - getPreset is case-insensitive and returns null for unknown names
 *   - findByBaseUrl is trailing-slash agnostic and case-insensitive
 *   - presetsByAuthMethod returns the right subset
 *   - no duplicate names across the registry
 *   - default models align with PROVIDER_DEFAULTS source-of-truth where
 *     both define the same provider
 */
import { describe, it, expect } from "vitest";
import {
  getPreset,
  listPresets,
  findByBaseUrl,
  presetsByAuthMethod,
  PRESET_COUNT,
  type ProviderPreset,
} from "../../src/providers/preset-library.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";

describe("preset-library", () => {
  it("ships at least 15 presets", () => {
    const presets = listPresets();
    expect(presets.length).toBeGreaterThanOrEqual(15);
    expect(PRESET_COUNT).toBe(presets.length);
  });

  it("listPresets returns a fresh array each call (no shared mutation)", () => {
    const a = listPresets() as ProviderPreset[];
    const b = listPresets() as ProviderPreset[];
    expect(a).not.toBe(b); // distinct array instances
    expect(a).toEqual(b);
  });

  it("getPreset is case-insensitive", () => {
    const lower = getPreset("anthropic");
    const upper = getPreset("ANTHROPIC");
    const mixed = getPreset("AnThRoPiC");
    expect(lower).not.toBeNull();
    expect(upper).not.toBeNull();
    expect(mixed).not.toBeNull();
    expect(upper).toEqual(lower);
    expect(mixed).toEqual(lower);
  });

  it("getPreset returns null for unknown names", () => {
    expect(getPreset("totally-fake-provider")).toBeNull();
    expect(getPreset("")).toBeNull();
  });

  it("every preset has the required fields populated", () => {
    for (const p of listPresets()) {
      expect(p.name).toBeTruthy();
      expect(p.label).toBeTruthy();
      expect(p.defaultModel).toBeTruthy();
      expect(["api-key", "oauth", "none"]).toContain(p.authMethod);
      // baseUrl can be empty for non-HTTP providers (oauth-spawn)
      expect(typeof p.baseUrl).toBe("string");
    }
  });

  it("no duplicate preset names across the registry", () => {
    const names = listPresets().map((p) => p.name);
    const unique = new Set(names);
    expect(unique.size).toBe(names.length);
  });

  it("findByBaseUrl is trailing-slash agnostic", () => {
    const expected = getPreset("openai");
    expect(expected).not.toBeNull();
    const a = findByBaseUrl("https://api.openai.com/v1");
    const b = findByBaseUrl("https://api.openai.com/v1/");
    const c = findByBaseUrl("HTTPS://API.OPENAI.COM/v1");
    expect(a).toEqual(expected);
    expect(b).toEqual(expected);
    expect(c).toEqual(expected);
  });

  it("findByBaseUrl returns null when no preset matches", () => {
    expect(findByBaseUrl("https://example.com/nope")).toBeNull();
    expect(findByBaseUrl("")).toBeNull();
  });

  it("findByBaseUrl skips presets with empty baseUrl (oauth-spawn)", () => {
    // Empty string should not match the oauth-spawn presets even though
    // they have an empty baseUrl.
    expect(findByBaseUrl("")).toBeNull();
  });

  it("presetsByAuthMethod splits cleanly by auth method", () => {
    const apiKey = presetsByAuthMethod("api-key");
    const oauth = presetsByAuthMethod("oauth");
    const none = presetsByAuthMethod("none");
    const total = apiKey.length + oauth.length + none.length;
    expect(total).toBe(listPresets().length);
    for (const p of apiKey) expect(p.authMethod).toBe("api-key");
    for (const p of oauth) expect(p.authMethod).toBe("oauth");
    for (const p of none) expect(p.authMethod).toBe("none");
  });

  it("anthropic preset matches PROVIDER_DEFAULTS source-of-truth", () => {
    const anth = getPreset("anthropic");
    expect(anth).not.toBeNull();
    expect(anth!.defaultModel).toBe(PROVIDER_DEFAULTS["anthropic"]!.defaultModel);
  });

  it("openai preset matches PROVIDER_DEFAULTS source-of-truth", () => {
    const oa = getPreset("openai");
    expect(oa).not.toBeNull();
    expect(oa!.defaultModel).toBe(PROVIDER_DEFAULTS["openai"]!.defaultModel);
  });

  it("quarantines local and anonymous presets", () => {
    expect(getPreset("ollama")).toBeNull();
    expect(getPreset("public")).toBeNull();
    expect(getPreset("public-pollinations")).toBeNull();
    expect(listPresets().every((preset) => preset.authMethod !== "none")).toBe(true);
  });

  it("anthropic-cli and codex declare 'oauth' auth method", () => {
    const cli = getPreset("anthropic-cli");
    const codex = getPreset("codex");
    expect(cli).not.toBeNull();
    expect(codex).not.toBeNull();
    expect(cli!.authMethod).toBe("oauth");
    expect(codex!.authMethod).toBe("oauth");
  });

  it("includes the long-tail providers from the spec (groq, cerebras, mistral, deepseek, etc)", () => {
    const required = [
      "anthropic",
      "openai",
      "openrouter",
      "together",
      "groq",
      "cerebras",
      "mistral",
      "deepseek",
      "fireworks",
      "perplexity",
      "gemini",
      "xai",
      "huggingface",
      "nvidia",
      "codex",
      "copilot",
    ];
    for (const id of required) {
      expect(getPreset(id)).not.toBeNull();
    }
  });
});

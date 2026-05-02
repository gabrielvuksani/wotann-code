import { describe, it, expect } from "vitest";

import {
  resolveEffortMode,
  _defaultsForTesting,
  type EffortMode,
} from "../../src/core/effort-mode.js";

describe("effort-mode", () => {
  it("returns the bundled preset when providers list is empty", () => {
    const cfg = resolveEffortMode("eco", []);
    expect(cfg.mode).toBe("eco");
    // Round 60: model derived from PROVIDER_DEFAULTS, not hardcoded.
    expect(cfg.model).toBe(_defaultsForTesting().eco.model);
    expect(cfg.maxRetries).toBe(1);
    expect(cfg.parallelism).toBe(1);
  });

  it("returns the bundled preset when the preferred model is available", () => {
    const ecoFamily = _defaultsForTesting().power.model.split(":")[0]!;
    const preferred = _defaultsForTesting().power.model;
    const cfg = resolveEffortMode("power", [preferred, `${ecoFamily}:other`]);
    expect(cfg.model).toBe(preferred);
    expect(cfg.parallelism).toBe(3);
    expect(cfg.contextBudget).toBe(128_000);
  });

  it("falls back to family prefix match when preferred model is missing", () => {
    const turboFamily = _defaultsForTesting().turbo.model.split(":")[0]!;
    const oldVariant = `${turboFamily}:claude-sonnet-old`;
    const cfg = resolveEffortMode("turbo", [oldVariant]);
    expect(cfg.model).toBe(oldVariant);
    expect(cfg.parallelism).toBe(8);
    expect(cfg.costCap).toBe(-1);
  });

  it("falls back to first-available provider when no family match exists", () => {
    const cfg = resolveEffortMode("power", ["openai:gpt-4o", "groq:llama"]);
    expect(cfg.model).toBe("openai:gpt-4o");
    expect(cfg.maxRetries).toBe(2);
  });

  it("freezes the bundled defaults so they can't be mutated", () => {
    const defaults = _defaultsForTesting();
    expect(Object.isFrozen(defaults.eco)).toBe(true);
    expect(Object.isFrozen(defaults.power)).toBe(true);
    expect(Object.isFrozen(defaults.turbo)).toBe(true);
  });

  it("returns immutable configs (Object.isFrozen)", () => {
    const cfg = resolveEffortMode("turbo", ["anthropic:claude-opus"]);
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("handles all three modes without throwing", () => {
    const modes: EffortMode[] = ["eco", "power", "turbo"];
    for (const m of modes) {
      const cfg = resolveEffortMode(m, []);
      expect(cfg.mode).toBe(m);
      expect(cfg.maxRetries).toBeGreaterThan(0);
      expect(cfg.parallelism).toBeGreaterThan(0);
    }
  });
});

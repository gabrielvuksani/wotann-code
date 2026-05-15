/**
 * Tests for the compaction floor — DeepSeek-TUI v0.8.11 port.
 *
 * Covers:
 *   - Below floor: returns false even when threshold would fire
 *   - At/above floor + at/above threshold: returns true
 *   - At/above floor + below threshold: returns false
 *   - Per-provider table lookup (V4 vs Haiku vs default)
 *   - Unknown provider falls back to default floor
 *   - `floorFor` returns the same value the table holds
 *   - MINIMUM_AUTO_COMPACTION_TOKENS pins to 500K
 */

import { describe, it, expect } from "vitest";

import {
  MINIMUM_AUTO_COMPACTION_TOKENS,
  PROVIDER_COMPACTION_FLOORS,
  shouldCompact,
  floorFor,
} from "../../src/context/compaction-floor.js";

describe("compaction-floor — constants", () => {
  it("pins MINIMUM_AUTO_COMPACTION_TOKENS to 500_000", () => {
    expect(MINIMUM_AUTO_COMPACTION_TOKENS).toBe(500_000);
  });

  it("V4-class providers carry the 500K floor", () => {
    expect(PROVIDER_COMPACTION_FLOORS["claude-opus-4-7"]).toBe(MINIMUM_AUTO_COMPACTION_TOKENS);
    expect(PROVIDER_COMPACTION_FLOORS["claude-sonnet-4-6"]).toBe(MINIMUM_AUTO_COMPACTION_TOKENS);
  });

  it("Haiku (200K context) carries a 200K floor", () => {
    expect(PROVIDER_COMPACTION_FLOORS["claude-haiku-4-5"]).toBe(200_000);
  });

  it("default fallback is 100K (conservative ~128K-window assumption)", () => {
    expect(PROVIDER_COMPACTION_FLOORS["default"]).toBe(100_000);
  });
});

describe("compaction-floor — shouldCompact", () => {
  it("returns false when below the floor even if threshold would fire", () => {
    // V4: floor=500K. Tokens used = 100K, threshold = 50K — threshold says
    // YES but floor says NO. Floor wins.
    expect(
      shouldCompact(100_000, { threshold: 50_000, provider: "claude-opus-4-7" }),
    ).toBe(false);
  });

  it("returns true when above floor and above threshold", () => {
    // V4: floor=500K. Tokens used = 700K, threshold = 600K — both clear.
    expect(
      shouldCompact(700_000, { threshold: 600_000, provider: "claude-opus-4-7" }),
    ).toBe(true);
  });

  it("returns false when above floor but below threshold", () => {
    // V4: floor=500K. Tokens used = 600K, threshold = 800K. Above floor but
    // not yet at the engine's percentage trigger.
    expect(
      shouldCompact(600_000, { threshold: 800_000, provider: "claude-opus-4-7" }),
    ).toBe(false);
  });

  it("uses the Haiku floor for Haiku", () => {
    // Haiku: floor=200K. At 150K we're below the floor.
    expect(
      shouldCompact(150_000, { threshold: 50_000, provider: "claude-haiku-4-5" }),
    ).toBe(false);
    // At 250K we cleared the floor and the threshold.
    expect(
      shouldCompact(250_000, { threshold: 220_000, provider: "claude-haiku-4-5" }),
    ).toBe(true);
  });

  it("falls back to the default floor for unknown providers", () => {
    // default: floor=100K. At 50K we're below.
    expect(
      shouldCompact(50_000, { threshold: 30_000, provider: "made-up-model" }),
    ).toBe(false);
    // At 150K we clear floor and threshold.
    expect(
      shouldCompact(150_000, { threshold: 120_000, provider: "made-up-model" }),
    ).toBe(true);
  });

  it("falls back to default when provider is omitted", () => {
    expect(shouldCompact(50_000, { threshold: 30_000 })).toBe(false);
    expect(shouldCompact(150_000, { threshold: 120_000 })).toBe(true);
  });
});

describe("compaction-floor — floorFor", () => {
  it("returns the per-provider floor for known providers", () => {
    expect(floorFor("claude-opus-4-7")).toBe(MINIMUM_AUTO_COMPACTION_TOKENS);
    expect(floorFor("claude-haiku-4-5")).toBe(200_000);
  });

  it("returns the default floor for unknown providers", () => {
    expect(floorFor("made-up-model")).toBe(PROVIDER_COMPACTION_FLOORS["default"]);
    expect(floorFor(undefined)).toBe(PROVIDER_COMPACTION_FLOORS["default"]);
  });
});

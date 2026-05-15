/**
 * Tests for the compaction-floor wire in src/context/compaction.ts
 * (V9 ZW-3). The wire adds a `shouldAutoCompactWithFloor()` helper that
 * gates a pressure-based "needed" decision with the per-model token floor.
 *
 * Backward compat invariant: when the floor is crossed, the function
 * passes the pressure decision straight through. When below floor, it
 * always returns false regardless of threshold pressure.
 */

import { describe, it, expect } from "vitest";

import {
  shouldAutoCompactWithFloor,
  compactionFloorFor,
} from "../../src/context/compaction.js";
import {
  MINIMUM_AUTO_COMPACTION_TOKENS,
  PROVIDER_COMPACTION_FLOORS,
} from "../../src/context/compaction-floor.js";

describe("shouldAutoCompactWithFloor — V9 ZW-3 wire", () => {
  it("returns false when the engine says needed=false (no wasted call)", () => {
    expect(
      shouldAutoCompactWithFloor(false, 999_999, 100_000, "claude-opus-4-7"),
    ).toBe(false);
  });

  it("returns false below the V4 floor (500K) even with threshold-fire pressure", () => {
    // V4 model, 100K used, threshold says compact. Floor wins.
    expect(
      shouldAutoCompactWithFloor(true, 100_000, 50_000, "claude-opus-4-7"),
    ).toBe(false);
    expect(
      shouldAutoCompactWithFloor(true, 100_000, 50_000, "claude-sonnet-4-6"),
    ).toBe(false);
  });

  it("returns true above the V4 floor when threshold is satisfied", () => {
    // 600K used > 500K floor, threshold = 500K → should fire.
    expect(
      shouldAutoCompactWithFloor(true, 600_000, 500_000, "claude-opus-4-7"),
    ).toBe(true);
  });

  it("returns false above floor but below threshold (engine was over-eager)", () => {
    // 600K used > 500K floor, but threshold = 700K → don't fire yet.
    expect(
      shouldAutoCompactWithFloor(true, 600_000, 700_000, "claude-opus-4-7"),
    ).toBe(false);
  });

  it("uses Haiku floor (200K) for haiku models", () => {
    // Below Haiku floor: false.
    expect(
      shouldAutoCompactWithFloor(true, 100_000, 50_000, "claude-haiku-4-5"),
    ).toBe(false);
    // Above Haiku floor, threshold satisfied: true.
    expect(
      shouldAutoCompactWithFloor(true, 250_000, 200_000, "claude-haiku-4-5"),
    ).toBe(true);
  });

  it("falls back to default floor (100K) for unknown providers", () => {
    // 50K used < 100K default floor → false.
    expect(shouldAutoCompactWithFloor(true, 50_000, 25_000, "mystery-model")).toBe(
      false,
    );
    // 150K used > 100K default floor, threshold satisfied → true.
    expect(
      shouldAutoCompactWithFloor(true, 150_000, 120_000, "mystery-model"),
    ).toBe(true);
  });

  it("re-exports compactionFloorFor that matches the floor table", () => {
    expect(compactionFloorFor("claude-opus-4-7")).toBe(MINIMUM_AUTO_COMPACTION_TOKENS);
    expect(compactionFloorFor("claude-sonnet-4-6")).toBe(MINIMUM_AUTO_COMPACTION_TOKENS);
    expect(compactionFloorFor("claude-haiku-4-5")).toBe(200_000);
    expect(compactionFloorFor(undefined)).toBe(PROVIDER_COMPACTION_FLOORS["default"]);
    expect(compactionFloorFor("mystery-model")).toBe(PROVIDER_COMPACTION_FLOORS["default"]);
  });
});

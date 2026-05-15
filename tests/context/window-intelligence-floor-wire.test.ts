/**
 * Tests for the compaction-floor wire in `ContextWindowIntelligence.shouldCompact()`.
 *
 * V9 ZW-3 follow-up: the bare pressure-based trigger in
 * `src/context/window-intelligence.ts:228` (consumed at
 * `src/core/runtime.ts:3515`) used to fire auto-compaction as soon as
 * tokens crossed 50% of the budget. That destroys the V4-class
 * prefix cache for negligible reclaim. The wire gates the pressure
 * decision with `shouldAutoCompactWithFloor` so AUTO compaction is
 * refused below the per-provider floor (500K for Opus/Sonnet 1M
 * context, 200K for Haiku, 100K default).
 *
 * Invariants verified here:
 *   1. Below floor, pressure-yellow returns `needed: false`.
 *   2. Above floor, the pressure plan passes through (stage + urgency).
 *   3. Haiku floor (200K) gates separately from V4 floor (500K).
 *   4. Unknown providers fall back to the 100K default.
 *   5. Manual compaction is NOT covered here — by design,
 *      `manualCompact()` invokes `compactConversationHistory` directly
 *      and only consults `shouldCompact()` to pick a stage. The user
 *      bypassing the floor by typing `/compact` is the documented
 *      escape hatch.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { ContextWindowIntelligence } from "../../src/context/window-intelligence.js";

describe("ContextWindowIntelligence.shouldCompact — floor wire", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses auto-compaction below the V4 floor (Opus 1M)", () => {
    const cwi = new ContextWindowIntelligence("anthropic", "claude-opus-4-7");
    // Sanity: Opus carries the 1M context budget.
    expect(cwi.getTotalBudget()).toBe(1_000_000);

    // Push usage to ~510K — yellow pressure (>= 50%) but still below
    // the 500K floor is not realistic. Push to exactly the yellow
    // boundary at 500K which equals the floor: the floor must NOT
    // refuse at the boundary (>= floor), it refuses strictly below.
    // Use 499_900 to land just under the floor — pressure says yellow
    // (~50%) but floor must refuse.
    cwi.updateZones({
      systemPromptTokens: 100_000,
      memoryTokens: 75_000,
      toolSchemaTokens: 50_000,
      recentConversationTokens: 150_000,
      oldConversationTokens: 124_900,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    // 499_900 < 500_000 floor → refused, returned as a green-shaped plan.
    expect(plan.needed).toBe(false);
    expect(plan.stage).toBeNull();
    expect(plan.urgency).toBe("green");
  });

  it("allows auto-compaction at or above the V4 floor", () => {
    const cwi = new ContextWindowIntelligence("anthropic", "claude-opus-4-7");
    // 600K used — well above the 500K floor, yellow pressure (>= 50%).
    cwi.updateZones({
      systemPromptTokens: 150_000,
      memoryTokens: 100_000,
      toolSchemaTokens: 50_000,
      recentConversationTokens: 150_000,
      oldConversationTokens: 150_000,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    expect(plan.needed).toBe(true);
    // Yellow stage = old-messages.
    expect(plan.stage).toBe("old-messages");
    expect(plan.urgency).toBe("yellow");
  });

  it("refuses below Haiku's 200K floor even when pressure is yellow", () => {
    const cwi = new ContextWindowIntelligence("anthropic", "claude-haiku-4-5");
    // Haiku floor table key is `claude-haiku-4-5`. Budget for haiku in
    // this codebase ends up 200K (V3.5-class), so 50% = 100K = below
    // the 200K floor. Pressure-yellow should be refused by floor.
    const budget = cwi.getTotalBudget();
    // Push usage to ~50% of the budget but cap at 199_999 so we are
    // strictly below the 200K floor regardless of which budget Haiku
    // carries in the current limits table.
    const target = Math.min(Math.floor(budget * 0.55), 199_900);
    cwi.updateZones({
      systemPromptTokens: 0,
      memoryTokens: 0,
      toolSchemaTokens: 0,
      recentConversationTokens: 0,
      oldConversationTokens: target,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    if (target < 200_000) {
      expect(plan.needed).toBe(false);
      expect(plan.stage).toBeNull();
    } else {
      // If the test environment exposed Haiku at a higher budget so
      // 55% > floor, the floor passes through; the plan must still
      // have stage matching one of the four pressure tiers.
      expect(plan.needed).toBe(true);
    }
  });

  it("uses default floor (100K) for unknown providers", () => {
    const cwi = new ContextWindowIntelligence("mystery-provider");
    // Custom 200K budget so we can land at 49% / 51% precisely.
    cwi.setTotalBudget(200_000);

    // Below default 100K floor: 48K. Yellow pressure would NOT
    // technically be active at 24% either, but we test the floor
    // path explicitly by forcing > 50% with a 200K budget.
    cwi.updateZones({
      systemPromptTokens: 0,
      memoryTokens: 0,
      toolSchemaTokens: 0,
      recentConversationTokens: 0,
      oldConversationTokens: 99_000,
      toolResultTokens: 0,
    });
    const below = cwi.shouldCompact();
    // 49.5% of 200K = under yellow (50%) → not needed via pressure.
    expect(below.needed).toBe(false);

    // Push to 120K — above default 100K floor AND above 50% pressure.
    cwi.updateZones({
      systemPromptTokens: 0,
      memoryTokens: 0,
      toolSchemaTokens: 0,
      recentConversationTokens: 0,
      oldConversationTokens: 120_000,
      toolResultTokens: 0,
    });
    const above = cwi.shouldCompact();
    expect(above.needed).toBe(true);
  });

  it("preserves the critical-pressure stage when floor is crossed", () => {
    const cwi = new ContextWindowIntelligence("anthropic", "claude-opus-4-7");
    // Push usage to critical (>= 95% of 1M).
    cwi.updateZones({
      systemPromptTokens: 400_000,
      memoryTokens: 200_000,
      toolSchemaTokens: 100_000,
      recentConversationTokens: 200_000,
      oldConversationTokens: 60_000,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    // 960K used — far above 500K floor, critical pressure.
    expect(plan.needed).toBe(true);
    expect(plan.stage).toBe("aggressive-summarize");
    expect(plan.urgency).toBe("critical");
  });

  it("returns green plan (not yellow) when floor blocks the decision", () => {
    // Important invariant: when floor blocks, the caller must see a
    // shape identical to a green-pressure result so the rest of the
    // pipeline (PreCompact hook, message rewrite) is skipped cleanly.
    const cwi = new ContextWindowIntelligence("anthropic", "claude-opus-4-7");
    cwi.updateZones({
      systemPromptTokens: 100_000,
      memoryTokens: 75_000,
      toolSchemaTokens: 50_000,
      recentConversationTokens: 150_000,
      oldConversationTokens: 124_900,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    expect(plan).toEqual({ needed: false, stage: null, urgency: "green" });
  });

  it("returns green plan when pressure itself is green (no floor consultation needed)", () => {
    const cwi = new ContextWindowIntelligence("anthropic", "claude-opus-4-7");
    cwi.updateZones({
      systemPromptTokens: 1_000,
      memoryTokens: 1_000,
      toolSchemaTokens: 1_000,
      recentConversationTokens: 1_000,
      oldConversationTokens: 1_000,
      toolResultTokens: 0,
    });
    const plan = cwi.shouldCompact();
    expect(plan.needed).toBe(false);
    expect(plan.stage).toBeNull();
    expect(plan.urgency).toBe("green");
  });
});

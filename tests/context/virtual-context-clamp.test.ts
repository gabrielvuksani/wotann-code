import { describe, expect, it } from "vitest";
import { VirtualContextManager, type VCMessage } from "../../src/context/virtual-context.js";

describe("virtual-context usagePercent clamp (Round 31)", () => {
  it("never exceeds 1.0 even with mis-sized limit", () => {
    // Set a tight limit that forces overflow + verify the clamp.
    const m = new VirtualContextManager({ maxTokens: 100, strategy: "recency-weighted", reservePercent: 0.1, shardSize: 4, overlapMessages: 0 });
    const msgs: VCMessage[] = [];
    for (let i = 0; i < 10; i++) {
      msgs.push({
        role: "user",
        content: "x".repeat(80),
        tokenEstimate: 50,
        timestamp: Date.now() + i,
      });
    }
    // 10 × 50 = 500 tokens; limit=100; usable=90 → archives the rest.
    const result = m.virtualizeConversation(msgs);
    expect(result.active.usagePercent).toBeGreaterThanOrEqual(0);
    expect(result.active.usagePercent).toBeLessThanOrEqual(1);
  });

  it("returns 0% on empty conversation", () => {
    const m = new VirtualContextManager();
    const r = m.virtualizeConversation([]);
    expect(r.active.usagePercent).toBe(0);
  });

  it("clamps NaN/Infinity defensively", () => {
    // Drive a 0-limit edge case (division by zero → Infinity); the
    // clamp should flatten it to 0.
    const m = new VirtualContextManager({ maxTokens: 0, strategy: "recency-weighted", reservePercent: 0, shardSize: 1, overlapMessages: 0 });
    const r = m.virtualizeConversation([
      { role: "user", content: "hi", tokenEstimate: 10, timestamp: Date.now() },
    ]);
    expect(Number.isFinite(r.active.usagePercent)).toBe(true);
    expect(r.active.usagePercent).toBeGreaterThanOrEqual(0);
    expect(r.active.usagePercent).toBeLessThanOrEqual(1);
  });
});

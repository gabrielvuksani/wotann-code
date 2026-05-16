import { describe, it, expect, vi } from "vitest";
import {
  estimateTokens,
  annotatePromptForCaching,
  planWarmup,
  resolveCacheTtl,
  warmupCache,
  CacheHitTracker,
  type CachePrefix,
} from "../../src/providers/prompt-cache-warmup.js";

describe("estimateTokens", () => {
  it("approximates 1 token per 4 chars", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("x".repeat(400))).toBe(100);
  });

  it("rounds up", () => {
    expect(estimateTokens("a")).toBe(1);
  });
});

describe("annotatePromptForCaching", () => {
  it("no-cache produces plain block", () => {
    const r = annotatePromptForCaching("sys", "no-cache");
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0]?.cache_control).toBeUndefined();
  });

  it("whole puts cache_control on single block", () => {
    const r = annotatePromptForCaching("sys", "whole");
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0]?.cache_control?.type).toBe("ephemeral");
  });

  it("auto splits on ---delimiter when prefix is 60%+", () => {
    const big = "x".repeat(1000) + "\n\n---\n\nper-request instructions";
    const r = annotatePromptForCaching(big, "auto");
    expect(r.blocks).toHaveLength(2);
    expect(r.blocks[0]?.cache_control?.type).toBe("ephemeral");
    expect(r.blocks[1]?.cache_control).toBeUndefined();
  });

  it("auto falls back to whole when no split point", () => {
    const r = annotatePromptForCaching("short prompt", "auto");
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0]?.cache_control?.type).toBe("ephemeral");
  });
});

describe("planWarmup", () => {
  const longPrefix = (id: string, tokens: number): CachePrefix => ({
    id,
    content: "x".repeat(tokens * 4),
  });

  it("skips prefixes below minTokens", () => {
    const plan = planWarmup(
      [
        longPrefix("small", 100),
        longPrefix("big", 2000),
      ],
      { minTokens: 1024 },
    );
    expect(plan.toWarm.map((p) => p.id)).toEqual(["big"]);
    expect(plan.skipped[0]?.prefix.id).toBe("small");
  });

  it("sorts by expectedUses desc", () => {
    const prefixes: CachePrefix[] = [
      { id: "a", content: "x".repeat(5000), expectedUses: 2 },
      { id: "b", content: "x".repeat(5000), expectedUses: 10 },
    ];
    const plan = planWarmup(prefixes);
    expect(plan.toWarm[0]?.id).toBe("b");
  });

  it("caps at maxPrefixes", () => {
    const prefixes: CachePrefix[] = Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`,
      content: "x".repeat(5000),
    }));
    const plan = planWarmup(prefixes, { maxPrefixes: 3 });
    expect(plan.toWarm).toHaveLength(3);
    expect(plan.skipped.length).toBeGreaterThan(0);
  });
});

describe("warmupCache", () => {
  it("sends warmup requests", async () => {
    const prefixes: CachePrefix[] = [
      { id: "p1", content: "x".repeat(5000) },
      { id: "p2", content: "x".repeat(5000) },
    ];
    const sendFn = vi.fn(async () => {});
    const result = await warmupCache(prefixes, sendFn);
    expect(result.warmed).toBe(2);
    expect(result.failed).toBe(0);
    expect(sendFn).toHaveBeenCalledTimes(2);
  });

  it("records failures", async () => {
    const prefixes: CachePrefix[] = [{ id: "p1", content: "x".repeat(5000) }];
    const sendFn = async () => {
      throw new Error("network down");
    };
    const result = await warmupCache(prefixes, sendFn);
    expect(result.failed).toBe(1);
    expect(result.warmed).toBe(0);
  });

  it("respects concurrency limit", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const prefixes: CachePrefix[] = Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`,
      content: "x".repeat(5000),
    }));
    const sendFn = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
    };
    await warmupCache(prefixes, sendFn, { concurrency: 2, maxPrefixes: 10 });
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it("calls onWarmup per successful + failed", async () => {
    const callbacks: Array<{ id: string; success: boolean }> = [];
    await warmupCache(
      [
        { id: "ok", content: "x".repeat(5000) },
        { id: "bad", content: "x".repeat(5000) },
      ],
      async (p) => {
        if (p.id === "bad") throw new Error("fail");
      },
      {
        onWarmup: (id, _d, success) => callbacks.push({ id, success }),
      },
    );
    expect(callbacks).toHaveLength(2);
    expect(callbacks.find((c) => c.id === "ok")?.success).toBe(true);
    expect(callbacks.find((c) => c.id === "bad")?.success).toBe(false);
  });
});

describe("CacheHitTracker", () => {
  it("tracks hits + misses", () => {
    const tracker = new CacheHitTracker();
    tracker.recordHit(500);
    tracker.recordHit(300);
    tracker.recordMiss(1000);
    const stats = tracker.stats();
    expect(stats.hits).toBe(2);
    expect(stats.misses).toBe(1);
    expect(stats.hitRate).toBeCloseTo(2 / 3, 2);
    expect(stats.tokensRead).toBe(800);
    expect(stats.tokensWritten).toBe(1000);
  });

  it("reset clears counters", () => {
    const tracker = new CacheHitTracker();
    tracker.recordHit(100);
    tracker.reset();
    expect(tracker.stats().hits).toBe(0);
  });

  it("hitRate is 0 when no events", () => {
    const tracker = new CacheHitTracker();
    expect(tracker.stats().hitRate).toBe(0);
  });
});

// ── V9 T14.1b — 1h TTL variant ────────────────────────────────────────────
//
// 2026-05-16 S0-3: the default flipped. Anthropic changed the default
// `cache_control` TTL from 1h to 5min in March 2026. WOTANN now
// defaults to 1h (preserving pre-March-2026 behavior) and ALWAYS emits
// `ttl` explicitly on every marker — silent defaults are dangerous
// when the provider can change them under us.

describe("resolveCacheTtl", () => {
  it("defaults to 1h when no env gate (S0-3 preserves pre-March-2026 behavior)", () => {
    expect(resolveCacheTtl({})).toBe("1h");
  });

  it("returns 1h when legacy ENABLE_PROMPT_CACHING_1H=1 is set (no-op now)", () => {
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "1" })).toBe("1h");
  });

  it("returns 1h when ENABLE_PROMPT_CACHING_1H=true (case-insensitive)", () => {
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "true" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "TRUE" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: " True " })).toBe("1h");
  });

  it("WOTANN_CACHE_TTL=5m opts out to the post-March-2026 Anthropic default", () => {
    expect(resolveCacheTtl({ WOTANN_CACHE_TTL: "5m" })).toBe("5m");
  });

  it("legacy non-truthy values still resolve to 1h default (S0-3 change)", () => {
    // Before S0-3 these returned 5m because that was the default.
    // Now the default is 1h, so non-truthy legacy env values
    // fall through to the new default.
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "0" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "false" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "yes" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "" })).toBe("1h");
  });
});

describe("annotatePromptForCaching with explicit TTL", () => {
  it("whole strategy with ttl=1h emits ttl field on the marker", () => {
    const r = annotatePromptForCaching("sys".repeat(200), "whole", "1h");
    expect(r.blocks).toHaveLength(1);
    const marker = r.blocks[0]?.cache_control;
    expect(marker).toBeDefined();
    expect(marker?.type).toBe("ephemeral");
    expect(marker?.ttl).toBe("1h");
  });

  it("whole strategy with default ttl (S0-3: now defaults to 5m, explicit) emits ttl explicitly", () => {
    // S0-3: the function signature default is still "5m" (the
    // argument-level default) so callers who explicitly pass nothing
    // get 5m. But the WIRE format now ALWAYS includes `ttl` — never
    // omitted — to prevent the next default change from silently
    // regressing behavior.
    const r = annotatePromptForCaching("sys".repeat(200), "whole");
    expect(r.blocks).toHaveLength(1);
    const marker = r.blocks[0]?.cache_control;
    expect(marker).toBeDefined();
    expect(marker?.type).toBe("ephemeral");
    // S0-3 contract: ttl is ALWAYS defined — never undefined.
    expect(marker?.ttl).toBeDefined();
  });

  it("no-cache with ttl=1h still emits no cache_control (no-cache wins)", () => {
    const r = annotatePromptForCaching("sys", "no-cache", "1h");
    expect(r.blocks[0]?.cache_control).toBeUndefined();
  });

  it("auto split propagates ttl=1h to every cached block", () => {
    // Construct a prompt with a clear split point and >60% prefix.
    const stable = "identity".repeat(200); // ~1600 chars
    const volatile = "context";
    const prompt = `${stable}\n\n---\n${volatile}`;
    const r = annotatePromptForCaching(prompt, "auto", "1h");
    // Two blocks: stable (cached) + volatile (not cached)
    expect(r.blocks).toHaveLength(2);
    expect(r.blocks[0]?.cache_control?.ttl).toBe("1h");
    expect(r.blocks[1]?.cache_control).toBeUndefined();
  });
});

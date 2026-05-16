/**
 * Tests for S0-3 from research-2026-sota.md:
 *   Anthropic changed the default `cache_control` TTL from 1h to 5min
 *   in March 2026. Every WOTANN call site that previously omitted
 *   `ttl` was silently downgraded. This test pins:
 *     1. Every cache_control marker in WOTANN's hot path emits `ttl`
 *        explicitly (no implicit defaults).
 *     2. The default `resolveCacheTtl()` is now "1h" (preserves
 *        pre-March-2026 behavior unless opted out).
 *     3. `annotatePromptForCaching` outputs `ttl` on every marker.
 *     4. `toAnthropicCachedBlocks` emits an explicit `ttl: "1h"`.
 */

import { describe, it, expect } from "vitest";

import {
  resolveCacheTtl,
  annotatePromptForCaching,
} from "../../src/providers/prompt-cache-warmup.js";
import { toAnthropicCachedBlocks } from "../../src/memory/stable-prefix.js";

describe("resolveCacheTtl — defaults to 1h post-March-2026", () => {
  it("defaults to 1h when no env vars are set (S0-3 contract)", () => {
    expect(resolveCacheTtl({})).toBe("1h");
  });

  it("legacy ENABLE_PROMPT_CACHING_1H=1 still resolves to 1h (no-op now)", () => {
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "1" })).toBe("1h");
    expect(resolveCacheTtl({ ENABLE_PROMPT_CACHING_1H: "true" })).toBe("1h");
  });

  it("WOTANN_CACHE_TTL=5m opts out to the new Anthropic default", () => {
    expect(resolveCacheTtl({ WOTANN_CACHE_TTL: "5m" })).toBe("5m");
  });

  it("WOTANN_CACHE_TTL=1h explicitly forces 1h", () => {
    expect(resolveCacheTtl({ WOTANN_CACHE_TTL: "1h" })).toBe("1h");
  });

  it("unknown WOTANN_CACHE_TTL values fall back to 1h default", () => {
    expect(resolveCacheTtl({ WOTANN_CACHE_TTL: "bogus" })).toBe("1h");
  });

  it("WOTANN_CACHE_TTL takes precedence over legacy env", () => {
    // Explicit opt-out wins over the legacy "force 1h" env
    expect(
      resolveCacheTtl({ WOTANN_CACHE_TTL: "5m", ENABLE_PROMPT_CACHING_1H: "1" }),
    ).toBe("5m");
  });
});

describe("annotatePromptForCaching — every marker has explicit ttl", () => {
  // A prompt that survives the "whole" + "auto" paths
  const large = "x".repeat(8000);

  it("whole strategy emits explicit 1h ttl by default", () => {
    const result = annotatePromptForCaching(large, "whole", "1h");
    for (const block of result.blocks) {
      if (block.cache_control) {
        expect(block.cache_control.ttl).toBe("1h");
      }
    }
  });

  it("whole strategy emits explicit 5m ttl when caller opts in", () => {
    const result = annotatePromptForCaching(large, "whole", "5m");
    for (const block of result.blocks) {
      if (block.cache_control) {
        expect(block.cache_control.ttl).toBe("5m");
      }
    }
  });

  it("auto strategy emits explicit ttl on the cached block", () => {
    const text = "section A".repeat(500) + "\n\n## section B\n" + "section B".repeat(50);
    const result = annotatePromptForCaching(text, "auto", "1h");
    // At least one block has cache_control with explicit ttl
    const cached = result.blocks.filter((b) => b.cache_control);
    expect(cached.length).toBeGreaterThan(0);
    for (const block of cached) {
      expect(block.cache_control!.ttl).toBeDefined();
      expect(["1h", "5m"]).toContain(block.cache_control!.ttl);
    }
  });

  it("no-cache strategy omits cache_control entirely (no marker to ttl)", () => {
    const result = annotatePromptForCaching(large, "no-cache");
    for (const block of result.blocks) {
      expect(block.cache_control).toBeUndefined();
    }
  });
});

describe("toAnthropicCachedBlocks — stable-prefix path emits explicit 1h ttl", () => {
  it("emits empty array for empty prefix (no marker to TTL)", () => {
    expect(toAnthropicCachedBlocks("")).toEqual([]);
  });

  it("emits cache_control with explicit ttl: '1h'", () => {
    const blocks = toAnthropicCachedBlocks("This is a stable prefix");
    expect(blocks.length).toBe(1);
    const block = blocks[0]!;
    expect(block.cache_control.type).toBe("ephemeral");
    expect(block.cache_control.ttl).toBe("1h");
  });

  it("contract — `ttl` field is NEVER undefined on any emitted block", () => {
    const blocks = toAnthropicCachedBlocks("x".repeat(5000));
    for (const block of blocks) {
      expect(block.cache_control.ttl).toBe("1h");
      // Explicitly NOT undefined — the whole point of S0-3 is that
      // implicit/omitted ttl is dangerous post-March-2026.
      expect(block.cache_control.ttl).not.toBeUndefined();
    }
  });
});

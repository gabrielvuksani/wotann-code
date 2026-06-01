/**
 * Integration test: end-to-end provider fallback chain.
 * Verifies the complete flow: AgentBridge → RateLimiter → FallbackChain → Provider.
 *
 * INVARIANT: fallback only crosses explicitly configured remote processors.
 * Local and anonymous providers never become hidden last resorts.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { RateLimitManager } from "../../src/providers/rate-limiter.js";
import { buildFallbackChain, resolveNextProvider } from "../../src/providers/fallback-chain.js";
import type { ProviderName } from "../../src/core/types.js";

describe("Integration: End-to-End Provider Fallback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cascades through keyed remote providers and excludes Ollama", () => {
    const allProviders = new Set<ProviderName>([
      "anthropic", "openai", "copilot", "ollama", "openrouter",
    ]);
    const mgr = new RateLimitManager(["anthropic", "openai", "copilot", "ollama", "openrouter"]);

    const fallbacks: ProviderName[] = [];

    mgr.markRateLimited("anthropic", 60_000);
    const chain1 = buildFallbackChain("anthropic", allProviders, (p) => mgr.isRateLimited(p));
    const next1 = resolveNextProvider(chain1);
    expect(next1).toBe("openai");
    fallbacks.push(next1!);

    mgr.markRateLimited("openai", 60_000);
    const chain2 = buildFallbackChain("anthropic", allProviders, (p) => mgr.isRateLimited(p));
    const next2 = resolveNextProvider(chain2);
    expect(next2).toBe("copilot");
    fallbacks.push(next2!);

    mgr.markRateLimited("copilot", 60_000);
    const chain3 = buildFallbackChain("anthropic", allProviders, (p) => mgr.isRateLimited(p));
    const next3 = resolveNextProvider(chain3);
    expect(next3).toBe("openrouter");
    fallbacks.push(next3!);

    mgr.markRateLimited("openrouter", 60_000);
    const chain4 = buildFallbackChain("anthropic", allProviders, (p) => mgr.isRateLimited(p));
    const next4 = resolveNextProvider(chain4);
    expect(next4).toBeNull();

    expect(fallbacks).toEqual(["openai", "copilot", "openrouter"]);
  });

  it("refuses local Ollama while retaining keyed OpenRouter", () => {
    const freeOnly = new Set<ProviderName>(["ollama", "openrouter"]);
    const mgr = new RateLimitManager(["ollama", "openrouter"]);

    const chain = buildFallbackChain("ollama", freeOnly, (p) => mgr.isRateLimited(p));
    expect(chain.map((entry) => entry.provider)).toEqual(["openrouter"]);
  });

  it("fallback chain routes past a rate-limited provider without scrubbing it from the chain", () => {
    // Previously this test asserted `const userRequestedModel === "claude-opus-4-7"`
    // — a tautology against a locally-declared value. The real invariants are:
    //   1. When `anthropic` is rate-limited, the next-available provider is `openai`.
    //   2. `anthropic` is STILL in the chain but marked `rateLimited: true` — rate
    //      limits are transient, so we don't permanently scrub the provider.
    //   3. Every provider from the set appears exactly once in the chain.
    const allProviders = new Set<ProviderName>(["anthropic", "openai", "ollama"]);
    const mgr = new RateLimitManager(["anthropic", "openai", "ollama"]);

    mgr.markRateLimited("anthropic", 60_000);
    const chain = buildFallbackChain("anthropic", allProviders, (p) => mgr.isRateLimited(p));
    const fallbackProvider = resolveNextProvider(chain);

    expect(fallbackProvider).toBe("openai");
    const providerNames = chain.map((e) => e.provider);
    expect(providerNames).toContain("anthropic");
    const anthropicEntry = chain.find((e) => e.provider === "anthropic");
    expect(anthropicEntry?.rateLimited).toBe(true);
    expect(new Set(providerNames).size).toBe(chain.length);
    expect(new Set(providerNames)).toEqual(new Set(["anthropic", "openai"]));
  });

  it("RateLimitManager.isAllExhausted correctly tracks total exhaustion", () => {
    vi.useFakeTimers();
    const mgr = new RateLimitManager(["anthropic", "openai", "ollama"]);

    expect(mgr.isAllExhausted()).toBe(false);

    mgr.markRateLimited("anthropic", 60_000);
    mgr.markRateLimited("openai", 60_000);
    expect(mgr.isAllExhausted()).toBe(true);

    // After one resumes, no longer fully exhausted
    vi.advanceTimersByTime(61_000);
    expect(mgr.isAllExhausted()).toBe(false);
  });

  it("events track the complete cascade for UI display", () => {
    const mgr = new RateLimitManager(["anthropic", "openai", "copilot", "ollama"]);
    const events: Array<{ type: string; provider?: string; fallbackProvider?: string }> = [];
    mgr.onEvent((e) => events.push({ type: e.type, provider: e.provider, fallbackProvider: e.fallbackProvider }));

    // Cascade through multiple rate limits
    mgr.markRateLimited("anthropic", 60_000);
    mgr.findFallback("anthropic");

    mgr.markRateLimited("openai", 60_000);
    mgr.findFallback("openai");

    // Should have: rate-limited(anthropic), fallback, rate-limited(openai), fallback
    const rateLimitEvents = events.filter((e) => e.type === "rate-limited");
    const fallbackEvents = events.filter((e) => e.type === "fallback");

    expect(rateLimitEvents).toHaveLength(2);
    expect(fallbackEvents).toHaveLength(2);
    expect(fallbackEvents[0]!.fallbackProvider).toBeDefined();
  });
});

import { describe, it, expect } from "vitest";
import {
  buildFallbackChain,
  resolveNextProvider,
  describeFallbackChain,
} from "../../src/providers/fallback-chain.js";
import type { ProviderName } from "../../src/core/types.js";

describe("Provider Fallback Chain", () => {
  const allProviders = new Set<ProviderName>([
    "anthropic", "openai", "codex", "copilot", "ollama", "openrouter",
  ]);
  const noRateLimits = () => false;

  describe("buildFallbackChain", () => {
    it("puts preferred provider first", () => {
      const chain = buildFallbackChain("openai", allProviders, noRateLimits);
      expect(chain[0]!.provider).toBe("openai");
    });

    it("excludes local Ollama from the executable chain", () => {
      const chain = buildFallbackChain("anthropic", allProviders, noRateLimits);
      expect(chain.some((entry) => entry.provider === "ollama")).toBe(false);
    });

    it("keeps keyed remote providers in the executable chain", () => {
      const chain = buildFallbackChain("anthropic", allProviders, noRateLimits);
      expect(chain.map((entry) => entry.provider)).toEqual([
        "anthropic",
        "openai",
        "codex",
        "copilot",
        "openrouter",
      ]);
    });

    it("marks rate-limited providers correctly", () => {
      const isLimited = (p: ProviderName) => p === "anthropic";
      const chain = buildFallbackChain("anthropic", allProviders, isLimited);

      const anthropic = chain.find((e) => e.provider === "anthropic");
      expect(anthropic!.rateLimited).toBe(true);

      const openai = chain.find((e) => e.provider === "openai");
      expect(openai!.rateLimited).toBe(false);
    });

    it("does not expose local or anonymous providers as free fallbacks", () => {
      const chain = buildFallbackChain("anthropic", allProviders, noRateLimits);

      const ollama = chain.find((e) => e.provider === "ollama");
      expect(ollama).toBeUndefined();

      const anthropic = chain.find((e) => e.provider === "anthropic");
      expect(anthropic!.isFree).toBe(false);
    });

    it("keeps keyed remote free tiers but excludes the anonymous public tier", () => {
      const providers = new Set<ProviderName>([
        "anthropic",
        "public",
        "groq",
        "huggingface",
      ]);
      const chain = buildFallbackChain("anthropic", providers, noRateLimits);

      expect(chain.find((e) => e.provider === "public")).toBeUndefined();
      expect(chain.find((e) => e.provider === "groq")?.isFree).toBe(true);
      expect(chain.find((e) => e.provider === "huggingface")?.isFree).toBe(true);
    });

    it("only includes available providers", () => {
      const limited = new Set<ProviderName>(["anthropic", "ollama"]);
      const chain = buildFallbackChain("anthropic", limited, noRateLimits);

      expect(chain).toHaveLength(1);
      expect(chain.map((e) => e.provider)).toEqual(["anthropic"]);
    });

    it("refuses Ollama even when it is preferred", () => {
      const chain = buildFallbackChain("ollama", allProviders, noRateLimits);
      expect(chain.some((entry) => entry.provider === "ollama")).toBe(false);
      expect(chain.some((e) => e.provider === "anthropic")).toBe(true);
    });
  });

  describe("resolveNextProvider", () => {
    it("returns first non-rate-limited provider", () => {
      const chain = buildFallbackChain(
        "anthropic",
        allProviders,
        (p) => p === "anthropic",
      );

      const next = resolveNextProvider(chain);
      // Should skip anthropic (rate-limited) and return the next paid provider
      expect(next).not.toBe("anthropic");
      expect(next).toBeDefined();
    });

    it("returns null when all configured remote providers are rate-limited", () => {
      const allPaidLimited = () => true;

      const chain = buildFallbackChain("anthropic", allProviders, allPaidLimited);
      const next = resolveNextProvider(chain);

      expect(next).toBeNull();
    });

    it("does not retry a rate-limited anonymous or local last resort", () => {
      const allLimited = () => true;
      const chain = buildFallbackChain("anthropic", allProviders, allLimited);
      const next = resolveNextProvider(chain);

      expect(next).toBeNull();
    });

    it("returns null only when no providers at all", () => {
      const emptySet = new Set<ProviderName>();
      const chain = buildFallbackChain("anthropic", emptySet, noRateLimits);
      const next = resolveNextProvider(chain);
      expect(next).toBeNull();
    });
  });

  describe("describeFallbackChain", () => {
    it("produces human-readable chain description", () => {
      const chain = buildFallbackChain("anthropic", allProviders, noRateLimits);
      const desc = describeFallbackChain(chain);

      expect(desc).toContain("anthropic");
      expect(desc).toContain("available");
      expect(desc).toContain("→");
    });

    it("shows rate-limited status", () => {
      const chain = buildFallbackChain(
        "anthropic",
        allProviders,
        (p) => p === "anthropic",
      );
      const desc = describeFallbackChain(chain);
      expect(desc).toContain("rate-limited");
    });
  });

  describe("full cascade scenario", () => {
    it("anthropic limited → openai → codex → copilot → openrouter", () => {
      const limitedSet = new Set<ProviderName>(["anthropic"]);
      const chain = buildFallbackChain(
        "anthropic",
        allProviders,
        (p) => limitedSet.has(p),
      );

      // First should be anthropic (rate-limited)
      expect(chain[0]!.provider).toBe("anthropic");
      expect(chain[0]!.rateLimited).toBe(true);

      // Resolve should skip it and go to next paid
      const next = resolveNextProvider(chain);
      expect(next).not.toBe("anthropic");
      // Should be a paid provider, not free
      expect(["openai", "codex", "copilot"]).toContain(next);
    });

    it("all remote providers limited → returns null", () => {
      const allPaid = new Set<ProviderName>([
        "anthropic", "openai", "codex", "copilot", "openrouter", "nvidia",
      ]);
      const allPaidLimited = (p: ProviderName) => allPaid.has(p);

      const chain = buildFallbackChain("anthropic", allProviders, allPaidLimited);
      const next = resolveNextProvider(chain);

      expect(next).toBeNull();
    });
  });
});

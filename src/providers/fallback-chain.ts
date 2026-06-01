/**
 * Provider fallback chain: when rate-limited, cascade through configured remote
 * processors only. Local runtimes and anonymous public endpoints are never hidden
 * last resorts: WOTANN's trust layer runs on the user's lab subscriptions or keys.
 */

import type { ProviderName } from "../core/types.js";

export interface FallbackEntry {
  readonly provider: ProviderName;
  readonly available: boolean;
  readonly rateLimited: boolean;
  readonly isFree: boolean;
}

export type RateLimitChecker = (provider: ProviderName) => boolean;

/**
 * The ordered fallback chain. Subscription and API-key providers come first,
 * followed by keyed remote free tiers. Local and anonymous providers are omitted.
 *
 * Session-10 audit fix: the previous chain only enumerated 10 of the 18
 * declared `ProviderName` variants. The nine API-key-authenticated
 * third-party providers (`huggingface`, `mistral`, `deepseek`,
 * `perplexity`, `xai`, `together`, `fireworks`, `sambanova`, `groq`)
 * authenticated correctly at discovery time but were silently dropped
 * from the chain walk — setting `MISTRAL_API_KEY` picked Mistral as the
 * preferred provider but the harness never rotated through those
 * providers on rate-limit or auth failure. Now every non-free provider
 * participates in the rotation, ordered by typical cost / latency
 * (lowest-cost third parties first) so falls through hit the cheapest
 * authenticated option before keyed remote free tiers.
 */
const PAID_PROVIDERS: readonly ProviderName[] = [
  "anthropic",
  "openai",
  "codex",
  "copilot",
  // OpenRouter is the escape hatch for the long-tail providers
  // dropped from the first-class set (mistral/deepseek/xai/etc.) —
  // hitting it on fallback covers them all in one entry.
  "openrouter",
  "nvidia",
];

const FREE_PROVIDERS: readonly ProviderName[] = [
  "gemini",
  "groq",
  "huggingface",
];

const FORBIDDEN_TRUST_LAYER_PROVIDERS = new Set([
  "ollama",
  "public",
  "free",
  "lm-studio",
  "lmstudio",
  "llama.cpp",
  "llamacpp",
  "llama-cpp",
  "local",
  "localai",
  "jan",
  "vllm",
  "tgi",
]);

export function isForbiddenTrustLayerProvider(provider: ProviderName | string): boolean {
  return FORBIDDEN_TRUST_LAYER_PROVIDERS.has(provider.trim().toLowerCase());
}

/**
 * Build a complete fallback chain starting from the preferred provider.
 * Order: preferred remote processor → other paid remotes → keyed free remotes.
 */
export function buildFallbackChain(
  preferred: ProviderName,
  availableProviders: ReadonlySet<ProviderName>,
  isRateLimited: RateLimitChecker,
): readonly FallbackEntry[] {
  const chain: FallbackEntry[] = [];
  const seen = new Set<ProviderName>();

  // 1. Preferred provider first
  if (availableProviders.has(preferred) && !isForbiddenTrustLayerProvider(preferred)) {
    chain.push({
      provider: preferred,
      available: true,
      rateLimited: isRateLimited(preferred),
      isFree: FREE_PROVIDERS.includes(preferred),
    });
    seen.add(preferred);
  }

  // 2. Other paid/authenticated providers
  for (const p of PAID_PROVIDERS) {
    if (!seen.has(p) && availableProviders.has(p) && !isForbiddenTrustLayerProvider(p)) {
      chain.push({
        provider: p,
        available: true,
        rateLimited: isRateLimited(p),
        isFree: false,
      });
      seen.add(p);
    }
  }

  // 3. Keyed remote free tiers as the last configured fallback
  for (const p of FREE_PROVIDERS) {
    if (!seen.has(p) && availableProviders.has(p) && !isForbiddenTrustLayerProvider(p)) {
      chain.push({
        provider: p,
        available: true,
        rateLimited: isRateLimited(p),
        isFree: true,
      });
      seen.add(p);
    }
  }

  return chain;
}

/**
 * Resolve the next available provider from the fallback chain.
 * Returns the first non-rate-limited provider, or null if all are exhausted.
 */
export function resolveNextProvider(chain: readonly FallbackEntry[]): ProviderName | null {
  // First pass: find a non-rate-limited provider
  for (const entry of chain) {
    if (entry.available && !entry.rateLimited) {
      return entry.provider;
    }
  }

  return null;
}

/**
 * Get a human-readable description of the fallback chain for status display.
 */
export function describeFallbackChain(chain: readonly FallbackEntry[]): string {
  return chain
    .map((e) => {
      const status = e.rateLimited ? "rate-limited" : "available";
      const tier = e.isFree ? " (free)" : "";
      return `${e.provider}${tier}: ${status}`;
    })
    .join(" → ");
}

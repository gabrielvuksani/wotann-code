/**
 * Context window limits registry.
 *
 * This module distinguishes between:
 * - documented max context: the upper bound advertised by the provider/model
 * - effective max context: what WOTANN can actually rely on in the current session
 *
 * That distinction matters because some providers expose long-context tiers only
 * behind beta headers, account flags, or provider-managed routing.
 *
 * Per-model entries are stored in PROVIDER_DEFAULTS[provider].modelContextConfigs;
 * see src/providers/model-defaults.ts (ModelContextConfigData interface).
 * Folded in 2026-05-17 from a local MODEL_CONTEXT_MAP literal — same pattern
 * as the prior MODEL_FAMILY_PREFIXES and MODEL_PROFILES folds. Each provider
 * now owns its envKeys + baseUrl + defaultModel + modelFamilies +
 * modelHarnessProfiles + modelContextConfigs in a single source-of-truth.
 */

import { PROVIDER_DEFAULTS, type ModelContextConfigData } from "../providers/model-defaults.js";

export type ContextActivationMode =
  | "default"
  | "beta-header"
  | "subscription-route"
  | "provider-managed"
  | "local-config";

export interface ModelContextConfig {
  readonly model: string;
  readonly provider: string;
  /** Effective limit WOTANN can rely on right now. */
  readonly maxContextTokens: number;
  /** Upper bound documented by the vendor, when different. */
  readonly documentedMaxContextTokens: number;
  readonly defaultMaxOutputTokens: number;
  /** Whether the model has a higher tier than the default effective limit. */
  readonly supportsExtendedContext: boolean;
  readonly supportsPromptCaching: boolean;
  readonly inputCostPer1K: number;
  readonly cachedInputCostPer1K: number;
  readonly activationMode: ContextActivationMode;
  readonly notes?: string;
}

export interface ContextResolutionOptions {
  readonly enableExtendedContext?: boolean;
}

/**
 * Stage-0 pressure-relief config.
 *
 * Defaults match TruncateArgsSettings from langchain-ai/deepagents
 * libs/deepagents/deepagents/middleware/summarization.py:122-149 —
 * fire at 50% context, keep most-recent 10% of messages untouched,
 * clip per-arg payloads to 2000 chars.
 *
 * Stage-0 runs before the existing Stage-1 LLM-based summarization
 * in compactConversationHistory (~85% pressure). It targets the
 * tool-call args bloat that dominates coding sessions: write_file
 * content, edit_file patches, execute output. Truncation operates
 * on the prompt copy only — session.messages are preserved for
 * replay/retry semantics.
 */
export interface Stage0TruncationConfig {
  readonly enabled: boolean;
  readonly triggerFrac: number;
  readonly keepFrac: number;
  readonly maxArgLen: number;
  readonly clipMarker: string;
  /**
   * Upper bound: if usage exceeds this fraction, Stage-0 alone won't
   * help — let Stage-1 LLM summarization take over.
   */
  readonly stage1Frac: number;
}

export const DEFAULT_STAGE0_TRUNCATION: Stage0TruncationConfig = {
  enabled: true,
  triggerFrac: 0.5,
  keepFrac: 0.1,
  maxArgLen: 2000,
  clipMarker: "<...argument truncated>",
  stage1Frac: 0.85,
};

export interface OpusAvailability {
  readonly available: boolean;
  readonly provider: string | null;
  readonly maxTokens: number;
  readonly activationMode: ContextActivationMode | null;
  readonly requiresExplicitEnablement: boolean;
}

function normalizeModelName(model: string): string {
  return model.replace(/\s*\[1m\]\s*$/i, "").trim();
}

function requestsExtendedContext(model?: string): boolean {
  return model ? /\[1m\]\s*$/i.test(model) : false;
}

export function isExtendedContextEnabled(provider?: string, model?: string): boolean {
  if (process.env["WOTANN_ENABLE_EXTENDED_CONTEXT"] === "1") return true;
  if (provider === "anthropic" && process.env["ANTHROPIC_ENABLE_1M_CONTEXT"] === "1") return true;
  return requestsExtendedContext(model);
}

/**
 * Per-provider fallback defaults applied when the requested provider is known
 * but the specific model id isn't present in
 * `PROVIDER_DEFAULTS[provider].modelContextConfigs`. Same conservative
 * profiles the old MODEL_CONTEXT_MAP-based code used for unknown models —
 * each entry represents the safe baseline if a brand-new model id shows up
 * for an established provider. The provider keys here intentionally mirror
 * the canonical provider ids in PROVIDER_DEFAULTS so new providers added
 * upstream don't silently lose a fallback path.
 */
const PROVIDER_FALLBACK_DEFAULTS: Readonly<
  Record<string, Omit<ModelContextConfig, "model" | "provider">>
> = {
  anthropic: {
    maxContextTokens: 200_000,
    documentedMaxContextTokens: 200_000,
    defaultMaxOutputTokens: 8_192,
    supportsExtendedContext: false,
    supportsPromptCaching: true,
    inputCostPer1K: 0.003,
    cachedInputCostPer1K: 0.00075,
    activationMode: "default",
  },
  openai: {
    maxContextTokens: 128_000,
    documentedMaxContextTokens: 128_000,
    defaultMaxOutputTokens: 4_096,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0.005,
    cachedInputCostPer1K: 0.005,
    activationMode: "default",
  },
  codex: {
    maxContextTokens: 400_000,
    documentedMaxContextTokens: 400_000,
    defaultMaxOutputTokens: 16_000,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "subscription-route",
  },
  copilot: {
    maxContextTokens: 128_000,
    documentedMaxContextTokens: 128_000,
    defaultMaxOutputTokens: 4_096,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "provider-managed",
  },
  ollama: {
    maxContextTokens: 131_072,
    documentedMaxContextTokens: 131_072,
    defaultMaxOutputTokens: 4_096,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "local-config",
  },
  gemini: {
    maxContextTokens: 1_000_000,
    documentedMaxContextTokens: 1_000_000,
    defaultMaxOutputTokens: 8_192,
    supportsExtendedContext: false,
    supportsPromptCaching: true,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "default",
  },
  huggingface: {
    maxContextTokens: 128_000,
    documentedMaxContextTokens: 128_000,
    defaultMaxOutputTokens: 8_192,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "provider-managed",
  },
  free: {
    maxContextTokens: 128_000,
    documentedMaxContextTokens: 128_000,
    defaultMaxOutputTokens: 8_192,
    supportsExtendedContext: false,
    supportsPromptCaching: false,
    inputCostPer1K: 0,
    cachedInputCostPer1K: 0,
    activationMode: "provider-managed",
  },
};

/**
 * Final-stop fallback for unknown provider + unknown model. Conservative
 * 128K window with a pessimistic cost guess, ensuring callers always get
 * a usable config rather than throwing or undefined.
 */
const ULTIMATE_FALLBACK: Omit<ModelContextConfig, "model" | "provider"> = {
  maxContextTokens: 128_000,
  documentedMaxContextTokens: 128_000,
  defaultMaxOutputTokens: 4_096,
  supportsExtendedContext: false,
  supportsPromptCaching: false,
  inputCostPer1K: 0.01,
  cachedInputCostPer1K: 0.01,
  activationMode: "default",
};

function hydrate(
  model: string,
  provider: string,
  data: Omit<ModelContextConfig, "model" | "provider">,
): ModelContextConfig {
  return { model, provider, ...data };
}

function findExactConfig(model: string, provider: string): ModelContextConfigData | undefined {
  return PROVIDER_DEFAULTS[provider]?.modelContextConfigs?.[model];
}

function findCrossProviderConfig(
  model: string,
): { provider: string; data: ModelContextConfigData } | undefined {
  for (const providerKey of Object.keys(PROVIDER_DEFAULTS)) {
    const data = PROVIDER_DEFAULTS[providerKey]?.modelContextConfigs?.[model];
    if (data !== undefined) return { provider: providerKey, data };
  }
  return undefined;
}

function promoteIfExtended(base: ModelContextConfig, wantsExtended: boolean): ModelContextConfig {
  if (base.supportsExtendedContext && wantsExtended) {
    return {
      ...base,
      maxContextTokens: Math.max(base.maxContextTokens, base.documentedMaxContextTokens),
    };
  }
  return base;
}

/**
 * Look up context limits for a specific model and provider.
 * Returns an effective runtime profile, optionally promoting to the documented
 * long-context tier when the session explicitly enables it.
 *
 * Resolution order:
 *   1. exact (model, provider) in PROVIDER_DEFAULTS[provider].modelContextConfigs
 *   2. any provider's modelContextConfigs[model] — config is borrowed but the
 *      caller's `provider` is preserved (matches MODEL_CONTEXT_MAP's
 *      `{...modelMatch, provider}` cross-provider behavior)
 *   3. PROVIDER_FALLBACK_DEFAULTS[provider] — provider known, model unknown
 *   4. ULTIMATE_FALLBACK — neither provider nor model recognized
 */
export function getModelContextConfig(
  model: string,
  provider: string,
  options: ContextResolutionOptions = {},
): ModelContextConfig {
  const normalizedModel = normalizeModelName(model);
  const wantsExtended = options.enableExtendedContext ?? isExtendedContextEnabled(provider, model);

  const exactData = findExactConfig(normalizedModel, provider);
  if (exactData) {
    return promoteIfExtended(hydrate(normalizedModel, provider, exactData), wantsExtended);
  }

  const crossProviderMatch = findCrossProviderConfig(normalizedModel);
  if (crossProviderMatch) {
    return promoteIfExtended(
      hydrate(normalizedModel, provider, crossProviderMatch.data),
      wantsExtended,
    );
  }

  const providerFallback = PROVIDER_FALLBACK_DEFAULTS[provider];
  if (providerFallback) {
    return promoteIfExtended(hydrate(normalizedModel, provider, providerFallback), wantsExtended);
  }

  return promoteIfExtended(hydrate(normalizedModel, provider, ULTIMATE_FALLBACK), wantsExtended);
}

/**
 * Iterate every (model, provider, data) triple in the registry, scoped to
 * the caller's provider set. Shared by `getMaxAvailableContext`,
 * `getMaxDocumentedContext`, and `is1MContextAvailable` so all three
 * walk the registry through the same code path.
 */
function* iterateRegistryFor(
  providers: ReadonlySet<string>,
): Iterable<{ model: string; provider: string; data: ModelContextConfigData }> {
  for (const providerKey of Object.keys(PROVIDER_DEFAULTS)) {
    if (!providers.has(providerKey)) continue;
    const configs = PROVIDER_DEFAULTS[providerKey]?.modelContextConfigs;
    if (!configs) continue;
    for (const modelKey of Object.keys(configs)) {
      const data = configs[modelKey];
      if (data !== undefined) {
        yield { model: modelKey, provider: providerKey, data };
      }
    }
  }
}

/**
 * Get the maximum effective context across all available providers.
 */
export function getMaxAvailableContext(
  providers: ReadonlySet<string>,
  options: ContextResolutionOptions = {},
): number {
  let maxContext = 0;
  for (const { model, provider } of iterateRegistryFor(providers)) {
    const effective = getModelContextConfig(model, provider, options).maxContextTokens;
    if (effective > maxContext) maxContext = effective;
  }
  return maxContext || 128_000;
}

/**
 * Get the maximum documented context across all available providers.
 */
export function getMaxDocumentedContext(providers: ReadonlySet<string>): number {
  let maxContext = 0;
  for (const { data } of iterateRegistryFor(providers)) {
    if (data.documentedMaxContextTokens > maxContext) {
      maxContext = data.documentedMaxContextTokens;
    }
  }
  return maxContext || 128_000;
}

/**
 * Ollama KV cache optimization.
 */
export function getOllamaKVCacheConfig(modelContextLength: number): {
  readonly OLLAMA_KV_CACHE_TYPE: string;
  readonly numCtx: number;
  readonly description: string;
} {
  return {
    OLLAMA_KV_CACHE_TYPE: "q8_0",
    numCtx: modelContextLength,
    description: `KV cache quantized to q8_0 (2x context for same VRAM). Context: ${(modelContextLength / 1000).toFixed(0)}K tokens.`,
  };
}

/**
 * Reports whether any 1M+ long-context model is reachable given the
 * currently-available providers. Registry-driven: scans every provider's
 * `modelContextConfigs` for entries with
 * `documentedMaxContextTokens >= 1_000_000` whose provider is in the
 * caller-supplied set. As of 2026-05, Anthropic (opus + sonnet) and Ollama
 * (llama4-maverick) are the only providers in the registry advertising 1M+
 * but the check is no longer vendor-locked: a future Gemini-1M, Codex-1M,
 * or any other 1M-class model will register in PROVIDER_DEFAULTS and
 * automatically qualify.
 *
 * Exported under two names for back-compat:
 *   - `isOpus1MAvailable` — original name, retained so existing
 *     callers don't churn.
 *   - `is1MContextAvailable` — vendor-neutral alias for new code.
 */
export function is1MContextAvailable(
  providers: ReadonlySet<string>,
  options: ContextResolutionOptions = {},
): OpusAvailability {
  const candidates: Array<{
    effective: ModelContextConfig;
    documented: ModelContextConfigData;
  }> = [];
  for (const { model, provider, data } of iterateRegistryFor(providers)) {
    if (data.documentedMaxContextTokens < 1_000_000) continue;
    candidates.push({
      effective: getModelContextConfig(model, provider, options),
      documented: data,
    });
  }

  const best = candidates.reduce<ModelContextConfig | null>(
    (currentBest, current) =>
      !currentBest || current.effective.maxContextTokens > currentBest.maxContextTokens
        ? current.effective
        : currentBest,
    null,
  );

  const documentedBest = candidates.reduce<ModelContextConfigData | null>(
    (currentBest, current) =>
      !currentBest ||
      current.documented.documentedMaxContextTokens > currentBest.documentedMaxContextTokens
        ? current.documented
        : currentBest,
    null,
  );

  return {
    available: best !== null && best.maxContextTokens >= 1_000_000,
    provider: best?.provider ?? null,
    maxTokens: best?.maxContextTokens ?? 0,
    activationMode: best?.activationMode ?? null,
    requiresExplicitEnablement:
      best !== null &&
      best.maxContextTokens < 1_000_000 &&
      (documentedBest?.documentedMaxContextTokens ?? 0) >= 1_000_000,
  };
}

/**
 * Back-compat alias for `is1MContextAvailable`. The original name embedded
 * the Anthropic "Opus" trademark in the function id even though the check
 * was always whether ANY 1M+ context model is routable — see audit
 * 2026-05-16 vendor-agnostic finding. Existing callers (src/index.ts,
 * tests/) keep working through this alias; new code should prefer
 * `is1MContextAvailable`.
 */
export const isOpus1MAvailable = is1MContextAvailable;

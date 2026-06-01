// Type-only import — erased at runtime; no circular value dep with limits.ts
// even though limits.ts imports PROVIDER_DEFAULTS from this file. The actual
// data this type annotates (per-model context configs) is folded into the
// per-provider entries below; see ModelContextConfigData below + the
// modelContextConfigs field on ProviderDefault.
import type { ContextActivationMode } from "../context/limits.js";
import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

/**
 * Single source of truth for provider defaults (S1-16/17/18 follow-up).
 *
 * Every file that needs to know "what model should I use for provider X" or
 * "what worker/oracle pair should I escalate between" reads from this table
 * instead of hardcoding strings inline. Updating a model default or adding a
 * new provider happens in exactly one place.
 *
 * The table is intentionally data, not code — if the user wants to override
 * (for example to pin to an older Sonnet version), they can do so via
 * `~/.wotann/wotann.yaml` providers.<name>.model. Those user values beat
 * everything here.
 *
 * All values verified against provider docs on April 14, 2026.
 *
 * Wave DH-1: per-provider model id consts. Each provider's namespace is
 * distinct, so its current canonical model ids are pinned in a single block
 * here. When a provider ships a new flagship version, this is the ONLY place
 * the literal needs to change — every other file reads through
 * PROVIDER_DEFAULTS or these named consts. Keeping the literals here (rather
 * than scattered across adapters) makes future bumps a 1-line change.
 */

// ── Per-provider model id consts (source of truth) ────────────────────────
// Anthropic's current production lineup. claude-cli-backend.ts and
// anthropic-adapter.ts re-declare matching consts at top-of-file so each
// provider module owns its own copy of its provider-scoped namespace
// (QB#7 — no module-globals across provider boundaries).
const ANTHROPIC_OPUS = "claude-opus-4-7";
const ANTHROPIC_SONNET = "claude-sonnet-4-7";
// OpenAI's current production lineup as it appears in defaults below.
const OPENAI_DEFAULT = "gpt-5";
const OPENAI_ORACLE = "gpt-5.4";
// NVIDIA API Catalog exposes OpenAI-compatible chat completions at
// integrate.api.nvidia.com/v1. Keep NVIDIA's model ids in its own namespace.
const NVIDIA_DEFAULT = "meta/llama-3.1-70b-instruct";
const NVIDIA_WORKER = "meta/llama-3.1-8b-instruct";
const NVIDIA_ORACLE = "nvidia/llama-3.3-nemotron-super-49b-v1";
// AWS Bedrock uses Anthropic models with an `anthropic.` namespace prefix.
const BEDROCK_SONNET = "anthropic.claude-sonnet-4-7";
const BEDROCK_OPUS = "anthropic.claude-opus-4-7";

export interface ProviderDefault {
  /** Canonical flagship model — used when the user picks the provider with no
   *  model override. This is the "safe default" for chat/coding. */
  readonly defaultModel: string;
  /** Cheaper/faster model used as the worker in oracle/worker escalation. For
   *  Anthropic we use Sonnet (not Haiku) — Sonnet is the cheap-but-capable
   *  tier; Haiku is too weak for real coding loops. */
  readonly workerModel: string;
  /** Heavyweight model used on escalation. Must be strictly stronger than
   *  workerModel or escalation is a no-op. */
  readonly oracleModel: string;
  /** Env var names we check to detect whether the user has this provider
   *  configured. First-present-wins at discovery time. */
  readonly envKeys: readonly string[];
  /** One-line display label for UI attribution. */
  readonly label: string;
  /** Canonical base URL for the provider's REST API. Adapters that hit the
   *  provider directly (e.g. the OpenAI audio adapter for STT/TTS) read this
   *  rather than hardcoding the host inline, so user-pointable proxies
   *  (Azure-style frontends, internal gateways) can override in one place.
   *  Only set on providers that have a single canonical REST host — providers
   *  like `bedrock` or `vertex` that compute the host per-region leave it
   *  undefined and continue using their bespoke adapters. */
  readonly baseUrl?: string;
  /**
   * Model-id prefixes / substrings this provider claims. Used by
   * `providerSupportsModel()` in `src/core/agent-bridge.ts` to decide
   * whether a cross-provider hop can carry the user's chosen model
   * (matching prefix means the provider speaks that model id natively).
   *
   * Vendor-bias purge (folded in from MODEL_FAMILY_PREFIXES at
   * `src/core/agent-bridge.ts` so each provider owns ALL its vendor
   * knowledge, not just the model-id + envKeys + baseUrl):
   *   - Real-vendor providers list their own slug roots (e.g. anthropic:
   *     ["claude-"], gemini: ["gemini-"]).
   *   - Cloud aggregators (groq, sambanova, cerebras, bedrock) list the
   *     families they re-host.
   *   - Wildcard / alias providers (openai-compat, free, public) use
   *     `[]` so they only claim models the user explicitly picks.
   *
   * Empty array = the provider doesn't claim any model by prefix —
   * cross-provider hop will route via explicit `defaultModel` instead.
   */
  readonly modelFamilies: readonly string[];
  /**
   * Per-model harness profile, keyed on the bare model id (no provider
   * prefix). Optional because most providers don't have empirical harness
   * data for specific models — they fall through to DEFAULT_PROFILE_DATA
   * in `getModelProfile()`. Folded in from MODEL_PROFILES at
   * `src/intelligence/forgecode-techniques.ts` so each provider's adapter
   * owns its own per-model quirks alongside envKeys, baseUrl, defaultModel,
   * and modelFamilies (QB#19 — second source of truth eliminated). The
   * lookup-key context (provider + model) is NOT duplicated in the value;
   * `getModelProfile()` hydrates those fields on return.
   */
  readonly modelHarnessProfiles?: Readonly<Record<string, ModelHarnessProfileData>>;
  /**
   * Per-model context-window + cost configs, keyed on the bare model id.
   * Folded in from MODEL_CONTEXT_MAP at src/context/limits.ts. Optional
   * because not every provider has empirically-tested entries — unknown
   * models fall back to provider-level conservative defaults in
   * `getModelContextConfig()`. See `ModelContextConfigData` above.
   */
  readonly modelContextConfigs?: Readonly<Record<string, ModelContextConfigData>>;
}

/**
 * Per-model context-window + cost data. Folded in from MODEL_CONTEXT_MAP at
 * `src/context/limits.ts` so each provider owns its full per-model knowledge
 * (envKeys + baseUrl + defaultModel + modelFamilies + modelHarnessProfiles +
 * modelContextConfigs) in one place. Same pattern as the prior
 * MODEL_FAMILY_PREFIXES and MODEL_PROFILES folds.
 *
 * Storage is keyed by bare model id in the enclosing provider's
 * `modelContextConfigs` map; the public `ModelContextConfig` shape in
 * limits.ts adds `model` + `provider` at lookup time (hydrated from the
 * map key + provider key by `getModelContextConfig()`).
 *
 * Two values are intentionally separate:
 *   - `maxContextTokens`: what WOTANN can actually rely on right now
 *   - `documentedMaxContextTokens`: vendor-advertised upper bound (may
 *     require beta header / subscription route / account flag)
 * This drives the activation-mode plumbing in limits.ts.
 */
export interface ModelContextConfigData {
  readonly maxContextTokens: number;
  readonly documentedMaxContextTokens: number;
  readonly defaultMaxOutputTokens: number;
  readonly supportsExtendedContext: boolean;
  readonly supportsPromptCaching: boolean;
  readonly inputCostPer1K: number;
  readonly cachedInputCostPer1K: number;
  readonly activationMode: ContextActivationMode;
  readonly notes?: string;
}

/**
 * Empirical harness profile for a specific (provider, model) combination.
 * Drives how WOTANN drives that model: prompt style, tool-call format,
 * thinking style, etc. Values come from real model testing — they don't
 * compress to tier-level defaults. Storage is keyed by bare model id in
 * the enclosing provider's `modelHarnessProfiles` map; the provider + model
 * fields visible on the public `ModelHarnessProfile` shape are hydrated
 * at lookup time by `getModelProfile()`.
 */
export interface ModelHarnessProfileData {
  readonly promptStyle: "xml" | "markdown" | "json";
  readonly toolCallFormat: "native" | "xml-injected" | "json-injected";
  readonly thinkingStyle: "native-extended" | "cot-prompt" | "none";
  readonly maxToolCallsPerTurn: number;
  readonly preferredTemperature: number;
  readonly knownWeaknesses: readonly string[];
  readonly strengthAdjustments: readonly string[];
}

/**
 * Lookup table for every provider WOTANN supports.
 */
export const PROVIDER_DEFAULTS: Readonly<Record<string, ProviderDefault>> = {
  anthropic: {
    defaultModel: ANTHROPIC_SONNET,
    workerModel: ANTHROPIC_SONNET,
    oracleModel: ANTHROPIC_OPUS,
    envKeys: ["ANTHROPIC_API_KEY"],
    label: "Anthropic",
    modelFamilies: ["claude-"],
    modelHarnessProfiles: {
      [ANTHROPIC_OPUS]: {
        promptStyle: "xml",
        toolCallFormat: "native",
        thinkingStyle: "native-extended",
        maxToolCallsPerTurn: 20,
        preferredTemperature: 0.7,
        knownWeaknesses: ["over-verbose responses", "scope creep"],
        strengthAdjustments: ["excellent at multi-step reasoning", "strong code review"],
      },
      [ANTHROPIC_SONNET]: {
        promptStyle: "xml",
        toolCallFormat: "native",
        thinkingStyle: "native-extended",
        maxToolCallsPerTurn: 15,
        preferredTemperature: 0.5,
        knownWeaknesses: ["may skip verification steps"],
        strengthAdjustments: ["fast iteration", "good at targeted edits"],
      },
    },
    modelContextConfigs: {
      [ANTHROPIC_OPUS]: {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 128_000,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.005,
        cachedInputCostPer1K: 0.00125,
        activationMode: "default",
        notes: "1M context GA since March 13, 2026. No surcharge. Prompt caching: 75% savings.",
      },
      [ANTHROPIC_SONNET]: {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 64_000,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.003,
        cachedInputCostPer1K: 0.00075,
        activationMode: "default",
        notes: "1M context GA since March 13, 2026. Best value for long-context tasks.",
      },
      "claude-haiku-4-5": {
        maxContextTokens: 200_000,
        documentedMaxContextTokens: 200_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.0008,
        cachedInputCostPer1K: 0.0002,
        activationMode: "default",
      },
    },
  },
  "anthropic-cli": {
    defaultModel: ANTHROPIC_SONNET,
    workerModel: ANTHROPIC_SONNET,
    oracleModel: ANTHROPIC_OPUS,
    envKeys: [],
    label: "Claude (subscription)",
    modelFamilies: ["claude-"],
  },
  openai: {
    defaultModel: OPENAI_DEFAULT,
    workerModel: OPENAI_DEFAULT,
    oracleModel: OPENAI_ORACLE,
    envKeys: ["OPENAI_API_KEY"],
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    modelFamilies: ["gpt-", "o1-", "o3-"],
    modelHarnessProfiles: {
      [OPENAI_ORACLE]: {
        promptStyle: "markdown",
        toolCallFormat: "native",
        thinkingStyle: "cot-prompt",
        maxToolCallsPerTurn: 10,
        preferredTemperature: 0.6,
        knownWeaknesses: ["nested schema confusion", "path separator issues on unix"],
        strengthAdjustments: ["strong at structured output", "reliable JSON generation"],
      },
      "codex-cli": {
        promptStyle: "markdown",
        toolCallFormat: "json-injected",
        thinkingStyle: "none",
        maxToolCallsPerTurn: 8,
        preferredTemperature: 0.3,
        knownWeaknesses: ["limited context window", "minimal reasoning"],
        strengthAdjustments: ["extremely fast", "code-first approach"],
      },
    },
    modelContextConfigs: {
      [OPENAI_ORACLE]: {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 128_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0.0025,
        cachedInputCostPer1K: 0.0025,
        activationMode: "default",
        notes:
          "GPT-5.4 supports 1M context and 128K output per OpenAI docs (Apr 2026). Pricing: $2.50/M in, $15/M out.",
      },
      "gpt-5.3-codex": {
        maxContextTokens: 400_000,
        documentedMaxContextTokens: 400_000,
        defaultMaxOutputTokens: 16_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0.005,
        cachedInputCostPer1K: 0.005,
        activationMode: "default",
      },
      "gpt-4.1": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0.002,
        cachedInputCostPer1K: 0.002,
        activationMode: "default",
      },
      // OpenAI-compatible routes for non-OpenAI models. MODEL_CONTEXT_MAP
      // originally listed these under provider: "openai" because the
      // OpenAI-compat adapter routes them through the same client. Preserved
      // here for exact behavioral compatibility — getModelContextConfig
      // looks up `(model, "openai")` for these via the same path.
      "deepseek-v4": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.0003,
        cachedInputCostPer1K: 0.00003,
        activationMode: "default",
        notes:
          "DeepSeek V4 (March 2026). 1M context, cheapest per-token. Cached input 90% discount.",
      },
      "mistral-large-3": {
        maxContextTokens: 256_000,
        documentedMaxContextTokens: 256_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "default",
        notes: "Mistral Large 3 (41B active, 675B MoE). 256K context.",
      },
      "grok-3": {
        maxContextTokens: 131_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0.003,
        cachedInputCostPer1K: 0.003,
        activationMode: "default",
        notes: "Grok 3 from xAI. Documented 1M but practical ceiling ~131K. $3/M input.",
      },
    },
  },
  "openai-compat": {
    defaultModel: OPENAI_DEFAULT,
    workerModel: OPENAI_DEFAULT,
    oracleModel: OPENAI_ORACLE,
    envKeys: [],
    label: "OpenAI-compatible",
    // Wildcard: claims no model by prefix. Users opt in explicitly.
    modelFamilies: [],
  },
  codex: {
    defaultModel: "codexspark",
    workerModel: "codexspark",
    oracleModel: "codexplan",
    envKeys: [],
    label: "Codex (ChatGPT subscription)",
    modelFamilies: ["codex"],
    modelContextConfigs: {
      codexplan: {
        maxContextTokens: 400_000,
        documentedMaxContextTokens: 400_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "subscription-route",
        notes:
          "Subscription route mapped to the current public Codex/GPT-5-class 400K context tier.",
      },
      codexspark: {
        maxContextTokens: 400_000,
        documentedMaxContextTokens: 400_000,
        defaultMaxOutputTokens: 16_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "subscription-route",
      },
      codexmini: {
        maxContextTokens: 400_000,
        documentedMaxContextTokens: 400_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "subscription-route",
      },
    },
  },
  copilot: {
    defaultModel: "gpt-4.1",
    workerModel: "gpt-4.1",
    oracleModel: "gpt-5",
    envKeys: ["GH_TOKEN", "GITHUB_TOKEN"],
    label: "GitHub Copilot",
    modelFamilies: ["claude-", "gpt-"],
    modelContextConfigs: {
      "gpt-4.1": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 4_096,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
      // V14.3: bumped from "claude-sonnet-4" (retires June 15, 2026) to
      // current GA Copilot variant. Copilot's model namespace uses
      // dot-notation; underlying RLHF/context window unchanged.
      "claude-sonnet-4.7": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 4_096,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
      "gpt-5": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 16_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
    },
  },
  gemini: {
    defaultModel: "gemini-3.1-pro",
    workerModel: "gemini-2.5-flash",
    oracleModel: "gemini-3.1-pro",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_AI_API_KEY"],
    label: "Google Gemini",
    modelFamilies: ["gemini-"],
    modelHarnessProfiles: {
      "gemini-3.1-pro": {
        promptStyle: "json",
        toolCallFormat: "native",
        thinkingStyle: "native-extended",
        maxToolCallsPerTurn: 12,
        preferredTemperature: 0.5,
        knownWeaknesses: ["inconsistent tool argument names"],
        strengthAdjustments: ["strong multi-modal", "large context window"],
      },
    },
    modelContextConfigs: {
      "gemini-2.5-flash": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "default",
      },
      "gemini-2.5-pro": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.00125,
        cachedInputCostPer1K: 0.000315,
        activationMode: "default",
      },
      "gemini-2.0-flash": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "default",
        notes:
          "Deprecated by Google in favor of Gemini 2.5 Flash. Retained for backward compatibility.",
      },
      "gemini-3.1-pro-preview": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 65_536,
        supportsExtendedContext: false,
        supportsPromptCaching: true,
        inputCostPer1K: 0.00125,
        cachedInputCostPer1K: 0.000315,
        activationMode: "default",
        notes:
          "Google's latest Gemini 3.1 Pro Preview. 1M+ context, native tool calling, computer use support.",
      },
    },
  },
  vertex: {
    defaultModel: "gemini-3.1-pro",
    workerModel: "gemini-2.5-flash",
    oracleModel: "gemini-3.1-pro",
    envKeys: ["GOOGLE_APPLICATION_CREDENTIALS"],
    label: "Google Vertex AI",
    modelFamilies: ["gemini-"],
  },
  deepseek: {
    defaultModel: "deepseek-v4",
    workerModel: "deepseek-v4",
    oracleModel: "deepseek-r1",
    envKeys: ["DEEPSEEK_API_KEY"],
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    modelFamilies: ["deepseek-"],
  },
  xai: {
    defaultModel: "grok-4.1-fast",
    workerModel: "grok-4.1-fast",
    oracleModel: "grok-4",
    envKeys: ["XAI_API_KEY"],
    label: "xAI Grok",
    baseUrl: "https://api.x.ai/v1",
    modelFamilies: ["grok-"],
  },
  mistral: {
    defaultModel: "mistral-large-3",
    workerModel: "codestral",
    oracleModel: "mistral-large-3",
    envKeys: ["MISTRAL_API_KEY"],
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    modelFamilies: ["mistral-", "codestral", "mixtral-"],
  },
  free: {
    defaultModel: "llama-3.3-70b-versatile",
    workerModel: "llama-3.1-8b-instant",
    oracleModel: "llama-3.3-70b-versatile",
    envKeys: ["GROQ_API_KEY"],
    label: "Groq (free tier)",
    baseUrl: "https://api.groq.com/openai/v1",
    // Alias for groq — same physical endpoint. Claim Groq's families
    // so cross-provider hops route through this entry if the user
    // selected the "free" alias explicitly.
    modelFamilies: ["llama-", "mixtral-", "gemma-"],
    modelContextConfigs: {
      "cerebras-llama-3.3-70b": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
      "groq-llama-3.3-70b": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
    },
  },
  together: {
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    workerModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    oracleModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    envKeys: ["TOGETHER_API_KEY"],
    label: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    modelFamilies: ["meta-llama/", "mistralai/", "qwen/"],
  },
  fireworks: {
    defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    workerModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    oracleModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    envKeys: ["FIREWORKS_API_KEY"],
    label: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    modelFamilies: ["accounts/fireworks/", "llama-"],
  },
  perplexity: {
    defaultModel: "sonar",
    workerModel: "sonar",
    oracleModel: "sonar-pro",
    envKeys: ["PERPLEXITY_API_KEY"],
    label: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
    modelFamilies: ["sonar"],
  },
  huggingface: {
    defaultModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
    workerModel: "meta-llama/Meta-Llama-3.1-8B-Instruct",
    oracleModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
    envKeys: ["HF_TOKEN", "HUGGINGFACE_API_KEY", "HUGGING_FACE_HUB_TOKEN"],
    label: "HuggingFace",
    baseUrl: "https://router.huggingface.co/v1",
    modelFamilies: ["meta-llama/", "qwen/", "mistralai/"],
    modelContextConfigs: {
      "meta-llama/Llama-3.3-70B-Instruct": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
      "Qwen/Qwen3-Coder-480B-A35B-Instruct": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
      "deepseek-ai/DeepSeek-R1": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "provider-managed",
      },
    },
  },
  nvidia: {
    defaultModel: NVIDIA_DEFAULT,
    workerModel: NVIDIA_WORKER,
    oracleModel: NVIDIA_ORACLE,
    envKeys: ["NVIDIA_API_KEY", "NGC_API_KEY"],
    label: "NVIDIA API",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    // NVIDIA API Catalog publishes models under <vendor>/<slug>:
    // meta/llama-..., nvidia/llama-3.3-nemotron-..., mistralai/..., qwen/.
    modelFamilies: ["meta/", "nvidia/", "mistralai/", "qwen/"],
  },
  azure: {
    defaultModel: OPENAI_DEFAULT,
    workerModel: OPENAI_DEFAULT,
    oracleModel: OPENAI_ORACLE,
    envKeys: ["AZURE_OPENAI_API_KEY"],
    label: "Azure OpenAI",
    modelFamilies: ["gpt-", "o1-", "o3-"],
  },
  bedrock: {
    defaultModel: BEDROCK_SONNET,
    workerModel: BEDROCK_SONNET,
    oracleModel: BEDROCK_OPUS,
    envKeys: ["AWS_ACCESS_KEY_ID"],
    label: "AWS Bedrock",
    modelFamilies: ["claude-", "llama-", "mistral.", "amazon.titan", "cohere."],
  },
  sambanova: {
    defaultModel: "Meta-Llama-3.3-70B-Instruct",
    workerModel: "Meta-Llama-3.3-70B-Instruct",
    oracleModel: "Meta-Llama-3.3-70B-Instruct",
    envKeys: ["SAMBANOVA_API_KEY"],
    label: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    modelFamilies: ["llama-", "deepseek-", "qwen"],
  },
  ollama: {
    defaultModel: "gemma4:e4b",
    workerModel: "gemma4:e4b",
    oracleModel: "gemma4:26b",
    envKeys: [],
    label: "Ollama (local)",
    modelFamilies: [
      "llama-",
      "qwen",
      "gemma",
      "mistral-",
      "deepseek-",
      "nemotron",
      "hermes",
      "phi-",
    ],
    modelContextConfigs: {
      "qwen3-coder-next": {
        maxContextTokens: 131_072,
        documentedMaxContextTokens: 131_072,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "qwen3.5:27b": {
        maxContextTokens: 262_144,
        documentedMaxContextTokens: 262_144,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "devstral:24b": {
        maxContextTokens: 131_072,
        documentedMaxContextTokens: 131_072,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "gemma4:27b": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "gemma4:12b": {
        maxContextTokens: 128_000,
        documentedMaxContextTokens: 128_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "nemotron-cascade-2": {
        maxContextTokens: 131_072,
        documentedMaxContextTokens: 131_072,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "minimax-m2.7": {
        maxContextTokens: 200_000,
        documentedMaxContextTokens: 200_000,
        defaultMaxOutputTokens: 8_192,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
      },
      "llama4-maverick": {
        maxContextTokens: 1_000_000,
        documentedMaxContextTokens: 1_000_000,
        defaultMaxOutputTokens: 32_000,
        supportsExtendedContext: false,
        supportsPromptCaching: false,
        inputCostPer1K: 0,
        cachedInputCostPer1K: 0,
        activationMode: "local-config",
        notes: "Llama 4 Maverick 400B MoE (17B active). Requires massive VRAM for full 1M.",
      },
    },
  },
  cerebras: {
    defaultModel: "llama-4-scout-17b-16e",
    workerModel: "llama-4-scout-17b-16e",
    oracleModel: "llama-4-scout-17b-16e",
    envKeys: ["CEREBRAS_API_KEY"],
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    modelFamilies: ["llama-", "qwen", "deepseek-"],
  },
  // Groq named entry: registry.ts has its own `case "groq":` independent
  // of the `free` umbrella, so getProviderDefaults("groq") needs a real
  // entry rather than falling through to ollama. Mirrors the `free`
  // defaults since both adapter configs target the same Groq endpoint.
  groq: {
    defaultModel: "llama-3.3-70b-versatile",
    workerModel: "llama-3.1-8b-instant",
    oracleModel: "llama-3.3-70b-versatile",
    envKeys: ["GROQ_API_KEY"],
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    modelFamilies: ["llama-", "mixtral-", "gemma-"],
  },
  // OpenRouter cross-surface gap (Gap-1): users picking OpenRouter on iOS
  // pairing or desktop onboarding got silent registry drop. Now both the
  // registry case and these defaults exist. Default model is a free,
  // capable Llama variant so first-run works without a paid plan; users
  // override per-call. Worker model uses the same free tier; oracle
  // model uses Claude Sonnet which OpenRouter proxies.
  openrouter: {
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    workerModel: "meta-llama/llama-3.3-70b-instruct:free",
    oracleModel: "anthropic/claude-sonnet-4.5",
    envKeys: ["OPENROUTER_API_KEY"],
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    // OpenRouter slugs are <vendor>/<model>; we match the vendor
    // segment. "free" is the `:free` capacity-tier suffix.
    modelFamilies: [
      "meta-llama/",
      "anthropic/",
      "openai/",
      "google/",
      "deepseek/",
      "qwen/",
      "mistralai/",
      "x-ai/",
      "cohere/",
      "free",
    ],
  },
  // Free public tier (no signup, no API key). Backed by Pollinations.ai's
  // anonymous-tier OpenAI-compatible endpoint at text.pollinations.ai/openai.
  // Verified 2026-05-01 — anonymous requests are explicitly preserved per
  // their own deprecation notice ("Anonymous requests to text.pollinations.ai
  // are NOT affected"). The "openai" alias resolves to openai-fast (GPT-OSS
  // 20B Reasoning LLM) on OVH; "claude" / "mistral" / "gemini" are listed
  // upstream but require auth. We default to the anonymous-tier alias only.
  // This entry exists so a fresh install with no env keys still has a
  // working chat path on first run; users get pushed toward Anthropic /
  // Groq / Ollama once they're ready for higher rate limits.
  // envKeys: [] = always-on; placed last in PROVIDER_DEFAULTS so any real
  // configured provider beats it in detection order.
  public: {
    defaultModel: "openai",
    workerModel: "openai",
    oracleModel: "openai",
    envKeys: [],
    label: "Public free tier (no signup)",
    baseUrl: "https://text.pollinations.ai/openai",
    // Wildcard alias for the Pollinations anonymous endpoint — claims
    // no model by prefix; users hit this only by explicit selection.
    modelFamilies: [],
  },
} as const;

/**
 * Resolve the canonical model pair for a given provider. Unknown providers
 * fall back to a neutral "no opinion" pair (Ollama local), avoiding any
 * vendor-biased default.
 */
export function getProviderDefaults(provider: string | null | undefined): ProviderDefault {
  const fallback = PROVIDER_DEFAULTS[firstProviderKey()]!;
  if (!provider || isForbiddenTrustLayerProvider(provider)) return fallback;
  return PROVIDER_DEFAULTS[provider] ?? fallback;
}

/**
 * Return the canonical "first" provider key from PROVIDER_DEFAULTS.
 *
 * Used by call-sites that need a vendor-neutral fallback when nothing is
 * configured. The first entry in PROVIDER_DEFAULTS is the canonical
 * priority (insertion order is preserved by Record iteration). Existed
 * historically as inline `Object.keys(PROVIDER_DEFAULTS)[0] ?? "ollama"`
 * patterns scattered across 4+ files; the literal "ollama" / "anthropic"
 * fallback was flagged in the vendor-agnostic audit as a dead-but-still-
 * vendor-biased branch. Centralizing here means there's exactly one
 * "what's the canonical first provider" decision in the codebase.
 *
 * Safety: PROVIDER_DEFAULTS is declared `as const` with 20+ entries at
 * module load, so `Object.keys(PROVIDER_DEFAULTS).length === 0` is
 * unreachable. We assert non-empty rather than carry a string literal
 * fallback that would silently mask a future code-level bug.
 */
export function firstProviderKey(): string {
  const keys = Object.keys(PROVIDER_DEFAULTS);
  if (keys.length === 0) {
    throw new Error(
      "PROVIDER_DEFAULTS is empty — invariant violated: at least one provider must be registered at module load",
    );
  }
  return keys[0]!;
}

/**
 * Reverse lookup: given a set of env vars present, which provider should we
 * default to? Returns null when nothing is configured. Order follows the
 * defined key order in PROVIDER_DEFAULTS (iteration order of a Record
 * preserves insertion order in JS).
 */
export function detectProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { provider: string; model: string } | null {
  for (const [name, defaults] of Object.entries(PROVIDER_DEFAULTS)) {
    if (isForbiddenTrustLayerProvider(name)) continue;
    for (const key of defaults.envKeys) {
      if (env[key]) {
        return { provider: name, model: defaults.defaultModel };
      }
    }
  }
  return null;
}

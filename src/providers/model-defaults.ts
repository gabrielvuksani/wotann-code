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
  },
  copilot: {
    defaultModel: "gpt-4.1",
    workerModel: "gpt-4.1",
    oracleModel: "gpt-5",
    envKeys: ["GH_TOKEN", "GITHUB_TOKEN"],
    label: "GitHub Copilot",
    modelFamilies: ["claude-", "gpt-"],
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
    modelFamilies: ["deepseek-"],
  },
  xai: {
    defaultModel: "grok-4.1-fast",
    workerModel: "grok-4.1-fast",
    oracleModel: "grok-4",
    envKeys: ["XAI_API_KEY"],
    label: "xAI Grok",
    modelFamilies: ["grok-"],
  },
  mistral: {
    defaultModel: "mistral-large-3",
    workerModel: "codestral",
    oracleModel: "mistral-large-3",
    envKeys: ["MISTRAL_API_KEY"],
    label: "Mistral",
    modelFamilies: ["mistral-", "codestral", "mixtral-"],
  },
  free: {
    defaultModel: "llama-3.3-70b-versatile",
    workerModel: "llama-3.1-8b-instant",
    oracleModel: "llama-3.3-70b-versatile",
    envKeys: ["GROQ_API_KEY"],
    label: "Groq (free tier)",
    // Alias for groq — same physical endpoint. Claim Groq's families
    // so cross-provider hops route through this entry if the user
    // selected the "free" alias explicitly.
    modelFamilies: ["llama-", "mixtral-", "gemma-"],
  },
  together: {
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    workerModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    oracleModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    envKeys: ["TOGETHER_API_KEY"],
    label: "Together AI",
    modelFamilies: ["meta-llama/", "mistralai/", "qwen/"],
  },
  fireworks: {
    defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    workerModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    oracleModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    envKeys: ["FIREWORKS_API_KEY"],
    label: "Fireworks AI",
    modelFamilies: ["accounts/fireworks/", "llama-"],
  },
  perplexity: {
    defaultModel: "sonar",
    workerModel: "sonar",
    oracleModel: "sonar-pro",
    envKeys: ["PERPLEXITY_API_KEY"],
    label: "Perplexity",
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
  },
  cerebras: {
    defaultModel: "llama-4-scout-17b-16e",
    workerModel: "llama-4-scout-17b-16e",
    oracleModel: "llama-4-scout-17b-16e",
    envKeys: ["CEREBRAS_API_KEY"],
    label: "Cerebras",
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
  if (!provider) return PROVIDER_DEFAULTS["ollama"]!;
  return PROVIDER_DEFAULTS[provider] ?? PROVIDER_DEFAULTS["ollama"]!;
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
    for (const key of defaults.envKeys) {
      if (env[key]) {
        return { provider: name, model: defaults.defaultModel };
      }
    }
  }
  return null;
}

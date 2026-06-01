/**
 * Provider preset library — Port C (cc-switch port).
 *
 * Typed registry of provider presets. Each preset captures the ambient
 * data needed to construct an adapter for a provider WITHOUT requiring
 * the user to remember/type base URLs, default models, or auth flow.
 *
 * Pure data — no fs, no env reads, no network. Every entry is a
 * `ReadonlyProviderPreset`. Functions return new objects; no caches.
 *
 * Source-of-truth alignment: defaultModel values mirror
 * `model-defaults.ts` PROVIDER_DEFAULTS so a single bump there is
 * mechanically reflected here on the next sync (tests verify alignment).
 *
 * QB#7 per-call state: every public function returns a fresh array/copy.
 * QB#19 zombie check: registered with `wotann providers preset` /
 * `wotann providers presets` Commander subcommands; not orphaned.
 */

import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

// ── Types ───────────────────────────────────────────────────────────────

/**
 * Authentication flow the provider expects.
 *   "api-key"  — Bearer / x-api-key style header. Most providers.
 *   "oauth"    — Browser/CLI OAuth flow (Anthropic CLI, Codex, Copilot).
 *   "none"     — Local, no credential needed (Ollama).
 */
export type PresetAuthMethod = "api-key" | "oauth" | "none";

export interface ProviderPreset {
  /** Stable identifier (matches PROVIDER_DEFAULTS keys where possible). */
  readonly name: string;
  /** Human-readable label for UI attribution. */
  readonly label: string;
  /** API base URL. Empty string for non-HTTP providers (none/oauth-spawn). */
  readonly baseUrl: string;
  readonly authMethod: PresetAuthMethod;
  /** Model id sent when the user picks the provider with no override. */
  readonly defaultModel: string;
  /** Models-listing endpoint if the provider supports discovery. */
  readonly modelsEndpoint?: string;
  /** Env vars that, if present, indicate the user has this provider configured. */
  readonly envKeys: readonly string[];
}

// ── Registry ────────────────────────────────────────────────────────────

const PRESETS: readonly ProviderPreset[] = [
  {
    name: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    authMethod: "api-key",
    defaultModel: "claude-sonnet-4-7",
    modelsEndpoint: "https://api.anthropic.com/v1/models",
    envKeys: ["ANTHROPIC_API_KEY"],
  },
  {
    name: "anthropic-cli",
    label: "Claude (subscription via CLI)",
    baseUrl: "",
    authMethod: "oauth",
    defaultModel: "claude-sonnet-4-7",
    envKeys: [],
  },
  {
    name: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    authMethod: "api-key",
    defaultModel: "gpt-5",
    modelsEndpoint: "https://api.openai.com/v1/models",
    envKeys: ["OPENAI_API_KEY"],
  },
  {
    name: "ollama",
    label: "Ollama (local)",
    baseUrl: "http://localhost:11434",
    authMethod: "none",
    defaultModel: "gemma4:e4b",
    modelsEndpoint: "http://localhost:11434/api/tags",
    envKeys: [],
  },
  {
    name: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    authMethod: "api-key",
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    modelsEndpoint: "https://openrouter.ai/api/v1/models",
    envKeys: ["OPENROUTER_API_KEY"],
  },
  {
    name: "together",
    label: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    authMethod: "api-key",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    modelsEndpoint: "https://api.together.xyz/v1/models",
    envKeys: ["TOGETHER_API_KEY"],
  },
  {
    name: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    authMethod: "api-key",
    defaultModel: "llama-3.3-70b-versatile",
    modelsEndpoint: "https://api.groq.com/openai/v1/models",
    envKeys: ["GROQ_API_KEY"],
  },
  {
    name: "cerebras",
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    authMethod: "api-key",
    defaultModel: "llama-4-scout-17b-16e",
    modelsEndpoint: "https://api.cerebras.ai/v1/models",
    envKeys: ["CEREBRAS_API_KEY"],
  },
  {
    name: "mistral",
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    authMethod: "api-key",
    defaultModel: "mistral-large-3",
    modelsEndpoint: "https://api.mistral.ai/v1/models",
    envKeys: ["MISTRAL_API_KEY"],
  },
  {
    name: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    authMethod: "api-key",
    defaultModel: "deepseek-v4",
    modelsEndpoint: "https://api.deepseek.com/v1/models",
    envKeys: ["DEEPSEEK_API_KEY"],
  },
  {
    name: "fireworks",
    label: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    authMethod: "api-key",
    defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    modelsEndpoint: "https://api.fireworks.ai/inference/v1/models",
    envKeys: ["FIREWORKS_API_KEY"],
  },
  {
    name: "perplexity",
    label: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
    authMethod: "api-key",
    defaultModel: "sonar",
    envKeys: ["PERPLEXITY_API_KEY"],
  },
  {
    name: "gemini",
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authMethod: "api-key",
    defaultModel: "gemini-3.1-pro",
    modelsEndpoint: "https://generativelanguage.googleapis.com/v1beta/models",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_AI_API_KEY"],
  },
  {
    name: "xai",
    label: "xAI Grok",
    baseUrl: "https://api.x.ai/v1",
    authMethod: "api-key",
    defaultModel: "grok-4.1-fast",
    modelsEndpoint: "https://api.x.ai/v1/models",
    envKeys: ["XAI_API_KEY"],
  },
  {
    name: "huggingface",
    label: "HuggingFace",
    baseUrl: "https://router.huggingface.co/v1",
    authMethod: "api-key",
    defaultModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
    envKeys: ["HF_TOKEN", "HUGGINGFACE_API_KEY"],
  },
  {
    name: "nvidia",
    label: "NVIDIA API",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    authMethod: "api-key",
    defaultModel: "meta/llama-3.1-70b-instruct",
    modelsEndpoint: "https://integrate.api.nvidia.com/v1/models",
    envKeys: ["NVIDIA_API_KEY", "NGC_API_KEY"],
  },
  {
    name: "codex",
    label: "Codex (ChatGPT subscription)",
    baseUrl: "",
    authMethod: "oauth",
    defaultModel: "codexspark",
    envKeys: [],
  },
  {
    name: "copilot",
    label: "GitHub Copilot",
    baseUrl: "https://api.githubcopilot.com",
    authMethod: "oauth",
    defaultModel: "gpt-4.1",
    envKeys: ["GH_TOKEN", "GITHUB_TOKEN"],
  },
  {
    name: "sambanova",
    label: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    authMethod: "api-key",
    defaultModel: "Meta-Llama-3.3-70B-Instruct",
    modelsEndpoint: "https://api.sambanova.ai/v1/models",
    envKeys: ["SAMBANOVA_API_KEY"],
  },
  // Free public tier — Pollinations.ai anonymous OpenAI-compatible
  // endpoint. No API key, no signup. Always-on so wotann's first run
  // works out of the box; users move off it once they have a real
  // provider configured. authMethod "none" mirrors Ollama (also
  // credential-free); empty envKeys signals "no detection — always
  // available".
  {
    name: "public",
    label: "Public free tier (no signup)",
    baseUrl: "https://text.pollinations.ai/openai",
    authMethod: "none",
    defaultModel: "openai",
    modelsEndpoint: "https://text.pollinations.ai/models",
    envKeys: [],
  },
  // Public-tier sub-presets — these surface the individual anonymous
  // endpoints the `public` provider's fallback chain consults. They are
  // INFORMATIONAL: the registry's `case "public":` always uses the
  // multi-adapter chain, but listing them here means the picker UI and
  // `wotann providers presets` can show users the real list and the
  // research provenance for each.
  //
  // Source: src/providers/public-tier/pollinations.ts (cites
  // https://text.pollinations.ai/models verified 2026-05-01).
  {
    name: "public-pollinations",
    label: "Public · Pollinations (anonymous, primary)",
    baseUrl: "https://text.pollinations.ai/openai",
    authMethod: "none",
    defaultModel: "openai",
    modelsEndpoint: "https://text.pollinations.ai/models",
    envKeys: [],
  },
  // Source: src/providers/public-tier/llm7.ts (cites docs.llm7.io/limits,
  // api.llm7.io/v1/models verified 2026-05-02). 30 RPM anon, 120 RPM
  // with optional free token. Adds vision (GLM-4.6V) + Codestral.
  {
    name: "public-llm7",
    label: "Public · LLM7.io (anonymous, 30 RPM + vision)",
    baseUrl: "https://api.llm7.io/v1",
    authMethod: "none",
    defaultModel: "gpt-oss-20b",
    modelsEndpoint: "https://api.llm7.io/v1/models",
    envKeys: ["WOTANN_LLM7_TOKEN"],
  },
  // Source: src/providers/public-tier/ovhcloud.ts (cites OVHcloud
  // KB0065403 verified 2026-05-02). Anonymous 2 RPM/IP/model. First
  // WOTANN free-tier with Llama 3.3 70B + Qwen2.5-VL 72B vision +
  // Qwen3-Coder 256K context. EU-hosted.
  {
    name: "public-ovhcloud",
    label: "Public · OVHcloud (anonymous, 70B chat + vision)",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    authMethod: "none",
    defaultModel: "Meta-Llama-3.3-70B-Instruct",
    envKeys: [],
  },
  // Source: src/providers/public-tier/horde.ts (cites
  // https://stablehorde.net/ + https://oai.aihorde.net/ — anonymous
  // key 0000000000 verified 2026-05-01). Uncensored fallback.
  {
    name: "public-horde",
    label: "Public · AI Horde (anonymous, uncensored fallback)",
    baseUrl: "https://oai.aihorde.net/v1",
    authMethod: "none",
    defaultModel: "koboldcpp/Llama-3.1-8B-Instruct",
    envKeys: [],
  },
];

// Sanity-check at load time: no duplicate names. Throwing here is OK
// because this module is purely declarative — a duplicate would be a
// programming error caught at first import.
(() => {
  const seen = new Set<string>();
  for (const p of PRESETS) {
    if (seen.has(p.name)) {
      throw new Error(`preset-library: duplicate preset name "${p.name}"`);
    }
    seen.add(p.name);
  }
})();

// ── Public API ──────────────────────────────────────────────────────────

function isTrustLayerPreset(preset: ProviderPreset): boolean {
  return (
    !isForbiddenTrustLayerProvider(preset.name) &&
    !preset.name.startsWith("public-")
  );
}

/** Authenticated remote presets, in insertion order. Returns a fresh array each call. */
export function listPresets(): readonly ProviderPreset[] {
  return PRESETS.filter(isTrustLayerPreset);
}

/** Look up a preset by name. Returns null when no match. */
export function getPreset(name: string): ProviderPreset | null {
  if (!name) return null;
  const target = name.toLowerCase();
  for (const p of PRESETS) {
    if (p.name.toLowerCase() === target && isTrustLayerPreset(p)) return p;
  }
  return null;
}

/**
 * Find a preset by base URL (case-insensitive, trailing-slash agnostic).
 * Useful for reverse-resolving a user-supplied OPENAI_BASE_URL into a
 * known provider so we can pick the right adapter and default model.
 */
export function findByBaseUrl(url: string): ProviderPreset | null {
  if (!url) return null;
  const norm = url.toLowerCase().replace(/\/+$/, "");
  for (const p of PRESETS) {
    if (!isTrustLayerPreset(p)) continue;
    if (p.baseUrl.length === 0) continue;
    const candidate = p.baseUrl.toLowerCase().replace(/\/+$/, "");
    if (candidate === norm) return p;
  }
  return null;
}

/** Filter by auth method. */
export function presetsByAuthMethod(method: PresetAuthMethod): readonly ProviderPreset[] {
  return PRESETS.filter((p) => isTrustLayerPreset(p) && p.authMethod === method);
}

/** Total count — stable unless a preset is intentionally added/removed. */
export const PRESET_COUNT: number = PRESETS.filter(isTrustLayerPreset).length;

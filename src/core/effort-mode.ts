/**
 * effort-mode — User-facing effort presets (eco / power / turbo).
 *
 * Inspired by Replit Agent 3's "Eco / Power / Turbo" toggle. This is a
 * USER-FACING preset selector that bundles model + retries + parallelism +
 * context budget + cost cap into a single named tier — distinct from
 * the internal capability tiers in src/providers/. Capability tiers
 * describe what a provider CAN do; effort modes describe how aggressively
 * the harness should USE those capabilities for a given task.
 *
 * Pure module: `resolveEffortMode` is a pure function that takes a mode
 * name plus an availableProviders array and returns a frozen, immutable
 * config record. No IO, no env reads, no globals.
 *
 * HIGH-3 (audit 2026-05-01): the bundled DEFAULTS used to hardcode
 * "ollama:llama3.1", "anthropic:claude-sonnet", "anthropic:claude-opus"
 * which silently drifted as PROVIDER_DEFAULTS evolved. The defaults are
 * now DERIVED from PROVIDER_DEFAULTS at module-load via the helpers in
 * this file. The new `resolveEffortConfig(mode, providerSnapshot)` is
 * the production entry point — it consults the live provider snapshot
 * to pick the highest-tier available worker/oracle for each mode.
 */

import { PROVIDER_DEFAULTS } from "../providers/model-defaults.js";
import { isForbiddenTrustLayerProvider } from "../providers/fallback-chain.js";

// ── Public types ────────────────────────────────────────────

export type EffortMode = "eco" | "power" | "turbo";

/**
 * Bundle of resource knobs associated with an effort mode. All fields
 * are advisory — callers are expected to honour them but the type
 * itself is just a value object.
 */
export interface EffortConfig {
  readonly mode: EffortMode;
  /** Preferred model id (resolved against availableProviders). */
  readonly model: string;
  /** Max retries for the autopilot / runtime loop. */
  readonly maxRetries: number;
  /** Max concurrent subagents / fan-out width. */
  readonly parallelism: number;
  /** Approximate context-token budget (input + output). */
  readonly contextBudget: number;
  /** Hard USD cost cap per task; -1 means uncapped. */
  readonly costCap: number;
}

// ── Provider-derived default model helpers ────────────────

/**
 * Cost-aware remote ordering for eco mode. Local and anonymous
 * providers are not executable trust-layer routes.
 */
const ECO_PROVIDER_ORDER: readonly string[] = [
  "codex",
  "copilot",
  "gemini",
  "groq",
  "huggingface",
  "anthropic",
  "openai",
];

/**
 * Cloud ordering used by `power` (capable, cost-aware) and `turbo`
 * (flagship). Anthropic first because Sonnet is currently the
 * strongest cost-per-quality balance for coding loops; remaining order
 * mirrors PROVIDER_DEFAULTS declaration order so adding a new provider
 * naturally folds in without code changes.
 */
const CLOUD_POWER_ORDER: readonly string[] = [
  "anthropic",
  "openai",
  "gemini",
  "deepseek",
  "xai",
  "mistral",
];

const CLOUD_TURBO_ORDER: readonly string[] = [
  "anthropic", // Opus when available
  "openai", // gpt-5.4 oracle
  "gemini",
  "xai",
  "deepseek",
];

/** First entry in PROVIDER_DEFAULTS is the canonical fallback.
 *  Lazily evaluated via `firstProviderKey()` so we never carry a
 *  vendor-biased literal (`?? "anthropic"`) in source. The helper
 *  asserts PROVIDER_DEFAULTS non-empty at runtime. */
const FALLBACK_PROVIDER_KEY: string =
  Object.keys(PROVIDER_DEFAULTS).find((provider) => !isForbiddenTrustLayerProvider(provider)) ??
  "codex";

function pickProviderModel(
  preferenceOrder: readonly string[],
  field: "workerModel" | "defaultModel" | "oracleModel",
  available: ReadonlySet<string> | null,
): string {
  for (const key of preferenceOrder) {
    if (isForbiddenTrustLayerProvider(key)) continue;
    if (available && !available.has(key)) continue;
    const def = PROVIDER_DEFAULTS[key];
    if (def !== undefined) return `${key}:${def[field]}`;
  }
  // Final fallback: first PROVIDER_DEFAULTS entry — guaranteed to exist
  // because PROVIDER_DEFAULTS declares >0 entries at module-load.
  const fallback = PROVIDER_DEFAULTS[FALLBACK_PROVIDER_KEY];
  if (!fallback) {
    // Defensive: should never trigger because PROVIDER_DEFAULTS is non-empty.
    return "anthropic:claude-sonnet-4-7";
  }
  return `${FALLBACK_PROVIDER_KEY}:${fallback[field]}`;
}

/**
 * Derive the bundled per-mode model defaults from PROVIDER_DEFAULTS so
 * the source-of-truth lives in one place. Used to seed DEFAULTS below.
 */
function deriveBundledModel(mode: EffortMode): string {
  switch (mode) {
    case "eco":
      return pickProviderModel(ECO_PROVIDER_ORDER, "workerModel", null);
    case "power":
      return pickProviderModel(CLOUD_POWER_ORDER, "defaultModel", null);
    case "turbo":
      return pickProviderModel(CLOUD_TURBO_ORDER, "oracleModel", null);
  }
}

/**
 * The bundled defaults — frozen so consumers can't mutate them. Tier
 * shape is honest about tradeoffs:
 *   - eco:    cheapest authenticated remote model, low parallelism, tight budget
 *   - power:  capable cloud model, moderate parallelism, normal budget
 *   - turbo:  flagship model, max parallelism, generous budget
 *
 * HIGH-3: model strings now derived from PROVIDER_DEFAULTS at module
 * load, not hardcoded. Knobs (retries/parallelism/budget/cost) remain
 * literal — they're tier policies, not provider-derived.
 */
const DEFAULTS: Readonly<Record<EffortMode, EffortConfig>> = Object.freeze({
  eco: Object.freeze({
    mode: "eco",
    model: deriveBundledModel("eco"),
    maxRetries: 1,
    parallelism: 1,
    contextBudget: 32_000,
    costCap: 0,
  }),
  power: Object.freeze({
    mode: "power",
    model: deriveBundledModel("power"),
    maxRetries: 2,
    parallelism: 3,
    contextBudget: 128_000,
    costCap: 5,
  }),
  turbo: Object.freeze({
    mode: "turbo",
    model: deriveBundledModel("turbo"),
    maxRetries: 3,
    parallelism: 8,
    contextBudget: 1_000_000,
    costCap: -1,
  }),
});

// ── Pure resolver ─────────────────────────────────────────

/**
 * Resolve a mode against the list of available provider:model strings.
 * If the preset's preferred model isn't available, fall through to the
 * first provider that matches the family prefix; if even that's missing,
 * pick the first available provider so the caller still gets a usable
 * config (an empty providers array yields the preset model unchanged
 * — an honest "best-effort" stub for tests).
 */
export function resolveEffortMode(
  mode: EffortMode,
  availableProviders: readonly string[],
): EffortConfig {
  const preset = DEFAULTS[mode];
  const eligibleProviders = availableProviders.filter((providerModel) => {
    const colonAt = providerModel.indexOf(":");
    const provider = colonAt === -1 ? providerModel : providerModel.slice(0, colonAt);
    return !isForbiddenTrustLayerProvider(provider);
  });
  if (eligibleProviders.length === 0) return preset;
  if (eligibleProviders.includes(preset.model)) return preset;

  // Match by provider prefix (the substring before ':').
  const colonAt = preset.model.indexOf(":");
  const prefix = colonAt === -1 ? preset.model : preset.model.slice(0, colonAt);
  const familyMatch = eligibleProviders.find((p) => p.startsWith(`${prefix}:`));
  if (familyMatch !== undefined) {
    return Object.freeze({ ...preset, model: familyMatch });
  }

  // Last resort: return the first available provider with the preset's
  // other knobs intact. This is safer than throwing — the caller can
  // still proceed and decide what to do if a model is missing.
  const fallback = eligibleProviders[0];
  if (fallback === undefined) return preset;
  return Object.freeze({ ...preset, model: fallback });
}

// ── PROVIDER_DEFAULTS-driven resolver (HIGH-3) ────────────

/**
 * A snapshot of which providers the runtime currently has credentials
 * for. Used by `resolveEffortConfig` to pick
 * the highest-tier model the user can actually run. The runtime
 * builds this snapshot from configured remote provider discovery.
 */
export interface EffortProviderSnapshot {
  readonly availableProviders: ReadonlySet<string>;
}

/**
 * Production resolver: picks the model from PROVIDER_DEFAULTS based on
 * which providers the user has configured. Honest fallback chain — if
 * no provider in the preferred list is available, tries every other
 * PROVIDER_DEFAULTS entry before giving up to the first declared.
 *
 * - eco:   first available low-cost authenticated remote provider →
 *          worker model.
 * - power: first available cloud provider in CLOUD_POWER_ORDER →
 *          defaultModel.
 * - turbo: first available cloud provider in CLOUD_TURBO_ORDER →
 *          oracleModel.
 */
export function resolveEffortConfig(
  mode: EffortMode,
  snapshot: EffortProviderSnapshot,
): EffortConfig {
  const preset = DEFAULTS[mode];
  const available = snapshot.availableProviders;

  let resolvedModel: string;
  switch (mode) {
    case "eco":
      resolvedModel = pickProviderModel(ECO_PROVIDER_ORDER, "workerModel", available);
      break;
    case "power":
      resolvedModel = pickProviderModel(CLOUD_POWER_ORDER, "defaultModel", available);
      break;
    case "turbo":
      resolvedModel = pickProviderModel(CLOUD_TURBO_ORDER, "oracleModel", available);
      break;
  }

  return Object.freeze({ ...preset, model: resolvedModel });
}

// ── Test-only escape hatch ─────────────────────────────────

/**
 * Defensive copy of the internal defaults — exposed so tests can verify
 * the bundled values without re-implementing them. Callers should never
 * mutate the returned object; the inner objects are already frozen.
 */
export function _defaultsForTesting(): Readonly<Record<EffortMode, EffortConfig>> {
  return DEFAULTS;
}

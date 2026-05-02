/**
 * LibreChat-style multi-provider chat config —
 * inspired by https://github.com/danny-avila/LibreChat (`librechat.yaml`).
 *
 * WHAT
 *   Typed `LibreChatConfig` shape: a list of providers with endpoints +
 *   API-key references, a model->provider routing map, and named
 *   presets for one-click model+system-prompt combinations. Provides
 *   a STRUCTURAL validator only — no network/auth.
 *
 * WHY
 *   LibreChat's killer config feature is per-model presets; tools
 *   that emit/import the config need a typed validator. WOTANN's
 *   provider router stays separate; this is the typed config the
 *   router could consume.
 *
 * QUALITY BARS
 *   QB #6  honest validation — never throws.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads (does not actually read API keys).
 */

// ── Types ─────────────────────────────────────────────────

export interface ProviderConfig {
  readonly name: string;
  readonly baseURL: string;
  /** ENV var NAME holding the API key (not the key itself). */
  readonly apiKeyEnv: string;
  /** Models this provider serves. */
  readonly models: readonly string[];
}

export interface ChatPreset {
  readonly id: string;
  readonly title: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly temperature: number;
  readonly maxTokens?: number;
}

export interface LibreChatConfig {
  readonly providers: readonly ProviderConfig[];
  /** Model name -> provider name. Resolved at validation time. */
  readonly modelMap: Readonly<Record<string, string>>;
  readonly presets: readonly ChatPreset[];
}

// ── Validation ────────────────────────────────────────────

export interface ConfigIssue {
  readonly severity: "error" | "warning";
  readonly message: string;
}

export interface ConfigReport {
  readonly ok: boolean;
  readonly issues: readonly ConfigIssue[];
}

/**
 * Validate the structure of a LibreChat-style config. Confirms
 * provider names are unique, modelMap values reference existing
 * providers, every modelMap key appears in the corresponding
 * provider's `models` list, and presets reference known models.
 */
export function validateConfig(c: LibreChatConfig): ConfigReport {
  const issues: ConfigIssue[] = [];

  // Provider uniqueness + URL sanity
  const providerNames = new Set<string>();
  const providerByName = new Map<string, ProviderConfig>();
  for (const p of c.providers) {
    if (providerNames.has(p.name)) {
      issues.push({ severity: "error", message: `Duplicate provider name: ${p.name}` });
    } else {
      providerNames.add(p.name);
      providerByName.set(p.name, p);
    }
    if (!isValidUrl(p.baseURL)) {
      issues.push({
        severity: "error",
        message: `Provider ${p.name} has invalid baseURL: ${p.baseURL}`,
      });
    }
    if (typeof p.apiKeyEnv !== "string" || p.apiKeyEnv.length === 0) {
      issues.push({
        severity: "error",
        message: `Provider ${p.name} apiKeyEnv must be a non-empty string`,
      });
    }
    if (p.models.length === 0) {
      issues.push({
        severity: "warning",
        message: `Provider ${p.name} declares no models`,
      });
    }
  }

  // modelMap consistency
  for (const [model, providerName] of Object.entries(c.modelMap)) {
    const prov = providerByName.get(providerName);
    if (prov === undefined) {
      issues.push({
        severity: "error",
        message: `modelMap[${model}] references unknown provider ${providerName}`,
      });
      continue;
    }
    if (!prov.models.includes(model)) {
      issues.push({
        severity: "error",
        message: `Provider ${providerName} does not list model ${model}`,
      });
    }
  }

  // Preset model + temperature
  const presetIds = new Set<string>();
  for (const ps of c.presets) {
    if (presetIds.has(ps.id)) {
      issues.push({ severity: "error", message: `Duplicate preset id: ${ps.id}` });
    } else {
      presetIds.add(ps.id);
    }
    if (c.modelMap[ps.model] === undefined) {
      issues.push({
        severity: "error",
        message: `Preset ${ps.id} uses model ${ps.model} not present in modelMap`,
      });
    }
    if (!Number.isFinite(ps.temperature) || ps.temperature < 0 || ps.temperature > 2) {
      issues.push({
        severity: "error",
        message: `Preset ${ps.id} temperature must be in [0, 2], got ${ps.temperature}`,
      });
    }
    if (ps.maxTokens !== undefined && (!Number.isFinite(ps.maxTokens) || ps.maxTokens < 1)) {
      issues.push({
        severity: "error",
        message: `Preset ${ps.id} maxTokens must be >=1, got ${ps.maxTokens}`,
      });
    }
  }

  const hasErrors = issues.some((i) => i.severity === "error");
  return { ok: !hasErrors, issues };
}

/** Resolve the provider for a given model. Returns `null` when unknown. */
export function resolveProvider(c: LibreChatConfig, model: string): ProviderConfig | null {
  const name = c.modelMap[model];
  if (name === undefined) return null;
  const prov = c.providers.find((p) => p.name === name);
  return prov ?? null;
}

// ── Internals ─────────────────────────────────────────────

function isValidUrl(s: string): boolean {
  if (typeof s !== "string" || s.length === 0) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

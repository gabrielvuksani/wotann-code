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
 */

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

/**
 * The bundled defaults — frozen so consumers can't mutate them. Tier
 * shape is honest about tradeoffs:
 *   - eco:    cheapest local-first model, low parallelism, tight budget
 *   - power:  capable cloud model, moderate parallelism, normal budget
 *   - turbo:  flagship model, max parallelism, generous budget
 */
const DEFAULTS: Readonly<Record<EffortMode, EffortConfig>> = Object.freeze({
  eco: Object.freeze({
    mode: "eco",
    model: "ollama:llama3.1",
    maxRetries: 1,
    parallelism: 1,
    contextBudget: 32_000,
    costCap: 0,
  }),
  power: Object.freeze({
    mode: "power",
    model: "anthropic:claude-sonnet",
    maxRetries: 2,
    parallelism: 3,
    contextBudget: 128_000,
    costCap: 5,
  }),
  turbo: Object.freeze({
    mode: "turbo",
    model: "anthropic:claude-opus",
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
  if (availableProviders.length === 0) return preset;
  if (availableProviders.includes(preset.model)) return preset;

  // Match by provider prefix (the substring before ':').
  const colonAt = preset.model.indexOf(":");
  const prefix = colonAt === -1 ? preset.model : preset.model.slice(0, colonAt);
  const familyMatch = availableProviders.find((p) => p.startsWith(`${prefix}:`));
  if (familyMatch !== undefined) {
    return Object.freeze({ ...preset, model: familyMatch });
  }

  // Last resort: return the first available provider with the preset's
  // other knobs intact. This is safer than throwing — the caller can
  // still proceed and decide what to do if a model is missing.
  const fallback = availableProviders[0];
  if (fallback === undefined) return preset;
  return Object.freeze({ ...preset, model: fallback });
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

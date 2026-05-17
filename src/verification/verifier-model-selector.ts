/**
 * verifier-model-selector — pick a cheaper/faster model for the
 * verifier loop, given the main task's model + provider.
 *
 * Aider's `editor_model` / `weak_model_name` pattern, mapped to WOTANN.
 *
 * MOTIVATION
 *  The verifier (src/verification/judge-adapter.ts + verifier-engine.ts)
 *  by default calls whatever model the main agent uses. That wastes
 *  budget when the main is e.g. claude-opus-4-7 but a claude-haiku-4-5
 *  would gate the same way for ~1/10 the cost. Aider's insight: the
 *  verifier should be smaller, faster, cheaper than the main — its
 *  job is gating, not generating.
 *
 * STRATEGY (priority order)
 *  1. If `config.overrides` has an entry keyed `{provider}:{mainModel}`,
 *     use it. (highest precedence — user can pin any pairing)
 *  2. Else if `config.fallbacks[provider]` is set, use that.
 *  3. Else use the bundled DEFAULT_VERIFIER_TABLE entry for that provider.
 *  4. Else if the main model is itself in a known cheap tier
 *     (haiku / nano / mini / flash / lite / -free / -tiny), return same
 *     model (no downgrade) with reason "already-cheap-tier".
 *  5. Else return same model with reason "no-cheaper-known".
 *
 * CONSTRAINTS
 *  - QB#1 immutability: returns a fresh object; never mutates input.
 *  - QB#6 honest fallback: when nothing cheaper is known, we DON'T
 *    silently swap to a different provider. We return the same model
 *    with a `reason` field explaining why.
 *  - QB#7 per-call state: pure function, no module-level cache.
 *  - No I/O. No network. No file reads.
 */

/**
 * Final selection from the verifier-model picker.
 */
export interface VerifierModelSelection {
  readonly provider: string;
  readonly model: string;
  /** Why this model was chosen — one of the bundled REASON_* constants. */
  readonly reason: string;
}

/**
 * Optional pinning data passed by the caller.
 *
 *  - `overrides` — map keyed `{provider}:{mainModel}` to a forced pair.
 *    Highest precedence; lets a user pin "always use Haiku for opus-4-7".
 *  - `fallbacks` — provider-keyed table of fallback verifier models.
 *    Beats the bundled default table for that provider.
 */
export interface VerifierSelectorConfig {
  readonly overrides?: ReadonlyMap<string, { provider: string; model: string }>;
  readonly fallbacks?: Readonly<Record<string, string>>;
}

// ── Reason constants (stable string identifiers) ─────────────────

export const REASON_OVERRIDE = "override";
export const REASON_FALLBACK = "fallback";
export const REASON_TIER_DOWNGRADE = "tier-downgrade";
export const REASON_SAME_MODEL = "same-model-fallback";
export const REASON_ALREADY_CHEAP = "already-cheap-tier";
export const REASON_NO_CHEAPER = "no-cheaper-known";

// ── Default verifier table (bundled defaults per provider) ───────

/**
 * Provider -> default cheap verifier model.
 *
 * Picked for the AIDER-style insight: the verifier should be smaller
 * than the main. These names are CURRENT cheap-tier identifiers
 * per the WOTANN provider catalog (cross-checked against
 * src/telemetry/cost-tracker.ts and src/providers/public-tier/*).
 *
 * Local/on-device providers map to `same-model` — there's no smaller
 * model to swap to and downgrade isn't worth the harness complexity.
 *
 * Free-tier note: `public` maps to `nemotron-3-super-free` (cheaper
 * than `deepseek-v4-flash-free` per the cloud-probe audit). The
 * openrouter row routes to anthropic/claude-haiku-4-5 — Aider's
 * default editor model for the same reason.
 */
const DEFAULT_VERIFIER_TABLE: Readonly<Record<string, string>> = Object.freeze({
  anthropic: "claude-haiku-4-5",
  openai: "gpt-5-nano",
  gemini: "gemini-3-flash-lite",
  codex: "codex-mini",
  copilot: "gpt-5-nano",
  // Local/on-device — no cheaper sibling; same-model behavior is enforced
  // by the special handling below (these entries are never read because
  // we short-circuit on the provider name).
  public: "nemotron-3-super-free",
  openrouter: "anthropic/claude-haiku-4-5",
});

/**
 * Provider names where downgrade is meaningless (same model is the answer).
 * For these, even if the table has an entry we still return the main model.
 */
const NO_DOWNGRADE_PROVIDERS: ReadonlySet<string> = new Set([
  "openai-compat",
  "ollama",
  "llama-cpp",
  "lmstudio",
  "local",
  "vllm",
  "tgi",
]);

/**
 * Lowercase regex of "already-cheap" model-name fragments. If the main
 * model already matches one of these, downgrading further wastes effort
 * and may cross into "model too small to judge usefully" territory.
 */
const CHEAP_TIER_PATTERN = /(?:haiku|nano|mini|flash|lite|-free|-tiny|-3b|-1b|-1\.5b|-2b)/;

// ── Public API ───────────────────────────────────────────────────

/**
 * Pick a cheaper verifier model for the verifier loop.
 *
 * @param mainModel — the model id the main agent is using
 * @param mainProvider — the provider name (anthropic | openai | gemini | ...)
 * @param config — optional pinning overrides + fallbacks
 * @returns VerifierModelSelection with `provider`, `model`, `reason`
 *
 * QB#1 immutability: never mutates the input config. Returns a new
 * frozen object.
 *
 * QB#6 honest fallback: when no cheaper alternative is known, we
 * return the SAME model + provider with `reason: "no-cheaper-known"`
 * or `"already-cheap-tier"`. We do NOT cross provider boundaries.
 */
export function pickVerifierModel(
  mainModel: string,
  mainProvider: string,
  config?: VerifierSelectorConfig,
): VerifierModelSelection {
  // Defensive: callers may pass empty strings. Treat both as "unknown".
  const provider = mainProvider.trim();
  const model = mainModel.trim();

  // 1) `{provider}:{mainModel}` exact override wins.
  if (config?.overrides) {
    const overrideKey = `${provider}:${model}`;
    const pinned = config.overrides.get(overrideKey);
    if (pinned !== undefined) {
      return Object.freeze({
        provider: pinned.provider,
        model: pinned.model,
        reason: REASON_OVERRIDE,
      });
    }
  }

  // Local/on-device providers: same-model regardless of table entries.
  // Downgrade has no meaning here — there is no smaller sibling model
  // managed by the same daemon.
  if (NO_DOWNGRADE_PROVIDERS.has(provider)) {
    return Object.freeze({
      provider,
      model,
      reason: REASON_SAME_MODEL,
    });
  }

  // 2) Provider-keyed fallback wins over bundled defaults.
  const fallback = config?.fallbacks?.[provider];
  if (typeof fallback === "string" && fallback.length > 0) {
    // QB#6 honest fallback: if the user pinned the same model, surface
    // that as same-model rather than tier-downgrade.
    if (fallback === model) {
      return Object.freeze({
        provider,
        model,
        reason: REASON_SAME_MODEL,
      });
    }
    return Object.freeze({
      provider,
      model: fallback,
      reason: REASON_FALLBACK,
    });
  }

  // 3) Bundled default verifier table.
  const bundled = DEFAULT_VERIFIER_TABLE[provider];
  if (typeof bundled === "string" && bundled.length > 0) {
    // If the main model IS the bundled cheap tier already, no downgrade.
    if (bundled === model) {
      return Object.freeze({
        provider,
        model,
        reason: REASON_SAME_MODEL,
      });
    }
    return Object.freeze({
      provider,
      model: bundled,
      reason: REASON_TIER_DOWNGRADE,
    });
  }

  // 4) Main model is itself in a known cheap tier — don't downgrade further.
  if (CHEAP_TIER_PATTERN.test(model.toLowerCase())) {
    return Object.freeze({
      provider,
      model,
      reason: REASON_ALREADY_CHEAP,
    });
  }

  // 5) Nothing cheaper is known — return the main model honestly.
  return Object.freeze({
    provider,
    model,
    reason: REASON_NO_CHEAPER,
  });
}

/**
 * onboarding-auth-choices — the provider-agnostic auth list the
 * first-run OnboardingTour offers.
 *
 * User directive (2026-05-18): "Fuck automatically recognizing
 * people's subscriptions on device — follow the standardized way our
 * competitors do." Standardized auth = an API-key env var or an
 * explicit `wotann login`. PROVIDER_DEFAULTS already encodes the
 * split: real API-key providers carry `envKeys: ["X_API_KEY"]`; the
 * on-device subscription pseudo-providers carry `envKeys: []`. So the
 * tour's choices are *exactly* the registry entries that have envKeys
 * — derived, never hardcoded, and the subscription/auto-detect
 * surface is structurally excluded.
 */

import { PROVIDER_DEFAULTS } from "./model-defaults.js";
import { isForbiddenTrustLayerProvider } from "./fallback-chain.js";

export interface OnboardingAuthChoice {
  /** PROVIDER_DEFAULTS key — also the canonical provider id. */
  readonly id: string;
  /** Registry display label (e.g. "Anthropic", "Google Gemini"). */
  readonly label: string;
  /** One-line "how to authenticate" hint (env var or `wotann login`). */
  readonly hint: string;
}

/**
 * Build the auth-method list for the first-run tour from the provider
 * registry. Only providers with at least one auth env key are offered
 * (that filter is what keeps the subscription/auto-detect cesspool
 * out). Stable insertion order, deduped, frozen.
 */
export function buildOnboardingAuthChoices(): readonly OnboardingAuthChoice[] {
  const choices: OnboardingAuthChoice[] = [];
  const seen = new Set<string>();
  for (const [id, def] of Object.entries(PROVIDER_DEFAULTS)) {
    if (isForbiddenTrustLayerProvider(id)) continue;
    if (def.envKeys.length === 0) continue; // subscription / no-standard-auth
    if (seen.has(id)) continue;
    seen.add(id);
    const primary = def.envKeys[0] as string;
    choices.push(
      Object.freeze({
        id,
        label: def.label,
        hint: `set ${primary}, or run \`wotann login ${id}\``,
      }),
    );
  }
  return Object.freeze(choices);
}

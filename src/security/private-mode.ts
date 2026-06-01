/**
 * private-mode — zero-egress mode.
 *
 * WOTANN does not run local inference. Zero-egress therefore means no active
 * inference providers at all. This typed validation pass lets callers supply
 * the active provider list and a private-mode config; the validator
 * returns ok / violations.
 *
 * Pure module: no IO, no env reads, no fetch. The actual network
 * blocking lives elsewhere (in src/security/ssrf-guard.ts and the
 * provider router). This module is the policy declaration / audit.
 */

// ── Public types ────────────────────────────────────────────

export interface PrivateMode {
  /** Provider IDs allowed in private mode. Anything else is a violation. */
  readonly localOnlyProviders: readonly string[];
  /**
   * If true, the validator also reports any active provider that is
   * NOT in localOnlyProviders. If false, it only reports providers
   * declared as cloud (those are always violations regardless).
   */
  readonly assertNoOutbound: boolean;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

export interface PrivateModeInputs {
  readonly mode: PrivateMode;
  /** Active provider IDs for the current run. */
  readonly activeProviders: readonly string[];
  /** Provider IDs the harness considers cloud-only (always blocked). */
  readonly cloudProviders: readonly string[];
}

import { isForbiddenTrustLayerProvider } from "../providers/fallback-chain.js";

// ── Curated cloud-provider bank (used as default) ──────────

const KNOWN_CLOUD: readonly string[] = Object.freeze([
  "anthropic",
  "openai",
  "openrouter",
  "deepseek",
  "groq",
  "together",
  "fireworks",
  "perplexity",
  "google",
  "azure",
]);

export const KNOWN_CLOUD_PROVIDERS: readonly string[] = KNOWN_CLOUD;

const KNOWN_LOCAL: readonly string[] = Object.freeze([]);

export const KNOWN_LOCAL_PROVIDERS: readonly string[] = KNOWN_LOCAL;

// ── Pure validator ─────────────────────────────────────────

/**
 * Strip any "<vendor>:<model>" suffix down to the bare vendor name so
 * the allowlist matching is symmetrical regardless of how the caller
 * supplies provider IDs.
 */
function vendorOf(providerId: string): string {
  const colonAt = providerId.indexOf(":");
  return colonAt === -1 ? providerId : providerId.slice(0, colonAt);
}

/**
 * Validate a private-mode config against the active provider list.
 * Returns `{ ok, violations }`. `ok === true` iff `violations` is
 * empty. The function is total — never throws.
 */
export function validatePrivateMode(input: PrivateModeInputs): ValidationResult {
  const violations: string[] = [];
  const allow = new Set(input.mode.localOnlyProviders.map(vendorOf));
  const cloud = new Set(input.cloudProviders.map(vendorOf));

  for (const p of input.activeProviders) {
    const vendor = vendorOf(p);
    if (isForbiddenTrustLayerProvider(vendor)) {
      violations.push(`provider '${p}' is disabled in the WOTANN trust layer`);
      continue;
    }
    if (cloud.has(vendor)) {
      violations.push(`provider '${p}' is cloud — banned in private mode`);
      continue;
    }
    if (input.mode.assertNoOutbound && !allow.has(vendor)) {
      violations.push(`provider '${p}' is not in localOnlyProviders — assertNoOutbound is true`);
    }
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

/**
 * Construct the default private-mode config. WOTANN has no local inference
 * providers, so zero-egress permits no active inference provider.
 */
export function defaultPrivateMode(): PrivateMode {
  return Object.freeze({
    localOnlyProviders: KNOWN_LOCAL,
    assertNoOutbound: true,
  });
}

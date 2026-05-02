/**
 * private-mode — Brave Leo-style zero-egress / local-only mode.
 *
 * Brave Leo's flagship feature is "no data leaves the device" — all
 * inference runs locally and the harness asserts no outbound calls
 * occur. WOTANN's variant is a typed validation pass: callers supply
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

const KNOWN_LOCAL: readonly string[] = Object.freeze([
  "ollama",
  "lmstudio",
  "llamacpp",
  "openai-compatible-local",
  "wotann-local",
]);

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
 * Construct the default private-mode config that allows the curated
 * KNOWN_LOCAL providers and asserts no-outbound. Pure factory.
 */
export function defaultPrivateMode(): PrivateMode {
  return Object.freeze({
    localOnlyProviders: KNOWN_LOCAL,
    assertNoOutbound: true,
  });
}

/**
 * WOTANN home directory resolution.
 *
 * Centralizes the rule: the user's WOTANN data directory is
 * `process.env.WOTANN_HOME` when set, else `~/.wotann`.
 *
 * Background: prior to SB-10, only `src/session/creations.ts` honored
 * `WOTANN_HOME` — every other site silently used `homedir() + ".wotann"`,
 * so `wotann doctor` would inspect one directory while the daemon wrote to
 * another. This helper makes the env override actually work everywhere.
 *
 * Wire #27: also exposes a runtime-detection helper that delegates to
 * `src/intelligence/12factor/single-binary.ts:probeRuntime` so callers
 * (doctor, daemon, installer) can ask "are we in a SEA binary?" without
 * each site rolling its own `process.versions` check.
 *
 * Quality bars:
 *   - QB#7: pure function, env is read on every call (NOT cached at
 *     module load). Long-running tests can mutate process.env between
 *     calls and the next caller will see the new value.
 *   - QB#6: we never validate the path or touch the filesystem here.
 *     If the user points WOTANN_HOME at a non-existent directory, the
 *     downstream code (mkdirSync, readFileSync, etc.) will surface
 *     ENOENT in its natural shape — not crash inside this resolver.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import {
  probeRuntime,
  buildBinaryEnv,
  type RuntimeProbe,
  type RuntimeProbeInputs,
} from "../intelligence/12factor/single-binary.js";

/**
 * Canonical name of the override env var. Use this constant rather than
 * the raw string so renames and grep-audits stay typesafe.
 */
export const WOTANN_HOME_ENV_VAR = "WOTANN_HOME";

/**
 * Returns the WOTANN home directory: `process.env.WOTANN_HOME` if
 * set to a non-empty string, else `${homedir()}/.wotann`.
 *
 * Pure: re-reads `process.env` every call, no caching.
 */
export function resolveWotannHome(): string {
  const override = process.env[WOTANN_HOME_ENV_VAR];
  if (typeof override === "string" && override.length > 0) {
    return override;
  }
  return join(homedir(), ".wotann");
}

/**
 * Convenience helper for `${resolveWotannHome()}/<name>` — saves
 * callers from importing `join` separately and keeps the
 * env-override logic in one place.
 */
export function resolveWotannHomeSubdir(...segments: readonly string[]): string {
  return join(resolveWotannHome(), ...segments);
}

// ── Runtime detection (Wire #27) ───────────────────────

/**
 * Probe the current runtime without injecting test inputs. Reads
 * `process.versions`, `process.execArgv`, and a filtered view of
 * `process.env`. Pure on its inputs (per-call, no caching).
 *
 * Production callers (doctor, daemon, installer) call this to decide:
 *   - whether to read embedded assets via the SEA path
 *   - whether to print "running from binary" diagnostics
 *   - whether to enable the source-only DX features
 *
 * Tests should call `probeRuntime` directly with injected inputs;
 * this helper is the production wrapper that wires the real
 * `process.*` shape into the same probe.
 */
export function detectWotannRuntime(): RuntimeProbe {
  const inputs: RuntimeProbeInputs = {
    versions: process.versions as Readonly<Record<string, string | undefined>>,
    execArgv: process.execArgv,
    env: buildBinaryEnv(process.env as Readonly<Record<string, string | undefined>>),
  };
  return probeRuntime(inputs);
}

/**
 * Convenience: returns true when the WOTANN process is running from a
 * single-binary build (Node SEA / Bun compile / Deno compile) AND can
 * extract embedded assets. Returns false for source-mode runs.
 *
 * Pure: every call re-probes; no module-level cache.
 */
export function isWotannSingleBinary(): boolean {
  return detectWotannRuntime().canExtractAssets;
}

/**
 * Bundle: the home path AND the runtime probe in a single typed
 * result. Useful for diagnostic surfaces (`wotann doctor`) that need
 * both signals atomically. Pure on its inputs.
 */
export interface WotannHomeReport {
  readonly home: string;
  readonly runtime: RuntimeProbe;
  /** True when WOTANN_HOME env override was honored. */
  readonly overriddenByEnv: boolean;
}

export function reportWotannHome(): WotannHomeReport {
  const override = process.env[WOTANN_HOME_ENV_VAR];
  const overriddenByEnv = typeof override === "string" && override.length > 0;
  return Object.freeze({
    home: resolveWotannHome(),
    runtime: detectWotannRuntime(),
    overriddenByEnv,
  });
}

/**
 * Subscription SDK bridge gate — V9 T3.6 Wave 5 + 2026-05-15 default flip.
 *
 * `WOTANN_SUBSCRIPTION_SDK_ENABLED` controls whether the bridge spawns
 * the `claude` binary at all. When falsy, callers fall back to the
 * BYOK provider path (`createAnthropicAdapter()` over the public
 * Messages API).
 *
 * **2026-05-15 default change**: the bridge no longer defaults to ON.
 * Spawning the `claude` binary in-process is invisible-yet-impactful
 * (writes hooks, opens a local HTTP server, starts a sub-process pool)
 * and users reported it activating without consent. The default is now
 * OFF; users opt in via:
 *   1. Explicit `WOTANN_SUBSCRIPTION_SDK_ENABLED=1` env var, OR
 *   2. Persistent file at `~/.wotann/bridge-opt-in.json` written by
 *      the onboarding wizard's "Enable Claude SDK bridge?" step.
 *
 * Quality bars
 *   - QB #13 env guard: callers pass `env` explicitly so unit tests
 *     don't leak global state.
 *   - QB #6 honest defaults: silent activation of a sub-process pool
 *     is the antithesis of an honest default. New default = OFF.
 *   - QB #14: the flag's truthiness is verified by the integration
 *     test matrix in MASTER_PLAN_V9.md Tier 3.6.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);

const ENV_KEY = "WOTANN_SUBSCRIPTION_SDK_ENABLED";

const FALSY = new Set(["0", "false", "off", "no", "disabled", ""]);
const TRUTHY = new Set(["1", "true", "on", "yes", "enabled"]);

/** Persistent opt-in file written by the onboarding wizard. */
const PERSIST_FILE = "bridge-opt-in.json";

export interface SubscriptionFlagDecision {
  readonly enabled: boolean;
  /** Why the flag returned this verdict — used by `wotann doctor`. */
  readonly reason:
    | "env-truthy"
    | "env-falsy"
    | "env-unrecognized"
    | "env-missing"
    | "default-off"
    | "persist-opt-in";
}

export interface DecideOptions {
  /** Override env source for tests. */
  readonly env?: NodeJS.ProcessEnv;
  /** Override the persist-file path (tests inject a tmp dir). */
  readonly persistPath?: string;
}

function defaultPersistPath(): string {
  const home = homedir() || process.cwd();
  return join(home, ".wotann", PERSIST_FILE);
}

function readPersistFile(path: string): boolean | null {
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf-8").trim();
    if (raw.length === 0) return null;
    const parsed = JSON.parse(raw) as { enabled?: unknown };
    if (typeof parsed.enabled !== "boolean") return null;
    return parsed.enabled;
  } catch {
    return null;
  }
}

/**
 * Decide whether the SDK-in-process bridge is enabled. Order:
 *   1. Explicit env value (1/true/on → true; 0/false/off → false).
 *   2. Unrecognized non-empty env value → false (fail closed).
 *   3. Persistent opt-in file (~/.wotann/bridge-opt-in.json) → its value.
 *   4. Missing env + no persist file → default OFF.
 */
export function decideSubscriptionFlag(
  envOrOptions: NodeJS.ProcessEnv | DecideOptions = process.env,
): SubscriptionFlagDecision {
  // Backward-compat: positional `env` arg still works.
  const opts: DecideOptions =
    envOrOptions !== null &&
    typeof envOrOptions === "object" &&
    ("env" in envOrOptions || "persistPath" in envOrOptions)
      ? (envOrOptions as DecideOptions)
      : { env: envOrOptions as NodeJS.ProcessEnv };

  const env = opts.env ?? process.env;
  const raw = env[ENV_KEY];
  if (raw !== undefined) {
    const norm = raw.trim().toLowerCase();
    if (norm === "") {
      return { enabled: false, reason: "env-falsy" };
    }
    if (TRUTHY.has(norm)) {
      return { enabled: true, reason: "env-truthy" };
    }
    if (FALSY.has(norm)) {
      return { enabled: false, reason: "env-falsy" };
    }
    return { enabled: false, reason: "env-unrecognized" };
  }

  // Persistent opt-in: respected only when no env override exists.
  const persistPath = opts.persistPath ?? defaultPersistPath();
  const persisted = readPersistFile(persistPath);
  if (persisted === true) {
    return { enabled: true, reason: "persist-opt-in" };
  }
  // persisted === false OR null → default OFF.
  return { enabled: false, reason: "default-off" };
}

/**
 * User-facing message explaining the flag's current state. Used by
 * `wotann doctor` and the bridge startup banner.
 */
export function describeSubscriptionFlag(decision: SubscriptionFlagDecision): string {
  switch (decision.reason) {
    case "default-off":
      return "Claude SDK bridge disabled (default). Run `wotann onboarding` to enable.";
    case "persist-opt-in":
      return "Claude SDK bridge enabled (opted in via ~/.wotann/bridge-opt-in.json).";
    case "env-truthy":
      return `Claude SDK bridge enabled via ${ENV_KEY}.`;
    case "env-falsy":
      return `Claude SDK bridge disabled via ${ENV_KEY}; falling back to BYOK.`;
    case "env-unrecognized":
      return `Unrecognized value for ${ENV_KEY}; SDK bridge disabled (fail-closed). Use 0 or 1.`;
    case "env-missing":
      return "Claude SDK bridge disabled (no env, no persist file).";
    default: {
      const _exhaustive: never = decision.reason;
      void _exhaustive;
      return "Claude SDK bridge state unknown.";
    }
  }
}

/**
 * Helper for the onboarding wizard to persist the user's choice. Writes
 * `{ enabled: boolean, persistedAt: ISO8601 }` to
 * `~/.wotann/bridge-opt-in.json`. Returns the path written.
 */
export function persistSubscriptionOptIn(
  enabled: boolean,
  pathOverride?: string,
): { readonly path: string; readonly enabled: boolean } {
  const path = pathOverride ?? defaultPersistPath();
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = path.replace(/[\\/][^\\/]*$/, "");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    path,
    JSON.stringify({ enabled, persistedAt: new Date().toISOString() }, null, 2),
    { encoding: "utf-8" },
  );
  return { path, enabled };
}

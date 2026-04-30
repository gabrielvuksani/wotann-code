/**
 * Deterministic per-worktree port resolver.
 *
 * Round 9 — port from archon's worktree pattern. Previously every
 * KAIROS daemon (whether started in the main checkout, a git worktree,
 * or a Tauri sidecar from a different checkout) bound to the literal
 * port 3849. Two daemons running in parallel on the same machine
 * would collide on bind, with the second one failing or shadowing
 * the first depending on SO_REUSEADDR settings.
 *
 * This module hashes the working directory path with djb2 (cheap,
 * stable, no crypto dep) and projects the hash into a configurable
 * port range. Same path → same port across launches; different
 * paths → different ports without coordination. Lets a developer
 * spin up 5 worktrees in parallel and have 5 isolated daemons.
 *
 * **Override**: `WOTANN_COMPANION_PORT` always wins. The hash is the
 * default when nothing else is set. Tests inject `cwd` directly.
 */

const PORT_RANGE_START = 3849;
const PORT_RANGE_END = 3949; // 100-port window — fits 100 simultaneous worktrees.
const DEFAULT_FALLBACK_PORT = PORT_RANGE_START;

/**
 * djb2 hash. Fast, stable, no dep. We only need a uniform 32-bit
 * spread; cryptographic strength is irrelevant — collisions inside
 * a 100-port window are inevitable past ~13 entries (birthday bound)
 * but acceptable because users fix collisions by overriding the env.
 */
function djb2(input: string): number {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    // (hash * 33) ^ char
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  // Coerce to unsigned 32-bit so the modulo below is positive.
  return hash >>> 0;
}

/**
 * Resolve the WOTANN companion port for a given working directory.
 *
 * Precedence:
 *   1. `WOTANN_COMPANION_PORT` env var (parsed as int 1-65535)
 *   2. Deterministic hash of `cwd` projected into [PORT_RANGE_START,
 *      PORT_RANGE_END)
 *   3. Literal default (PORT_RANGE_START)
 *
 * Pure function — no side effects. Tests pass `cwd` and `env`
 * explicitly; production callers omit them and pick up the runtime
 * defaults.
 */
export function resolveCompanionPort(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): number {
  // Step 1 — explicit env override.
  const envValue = env["WOTANN_COMPANION_PORT"];
  if (envValue && envValue.trim().length > 0) {
    const parsed = Number.parseInt(envValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
      return parsed;
    }
    // Fall through on bad input rather than crashing — the user got
    // something wrong but we'd rather hash than fail to start.
  }

  // Step 2 — deterministic hash. Empty cwd defends against the (unlikely
  // but theoretically possible) edge where process.cwd() throws on a
  // deleted directory.
  if (cwd && cwd.length > 0) {
    const hash = djb2(cwd);
    const range = PORT_RANGE_END - PORT_RANGE_START;
    return PORT_RANGE_START + (hash % range);
  }

  // Step 3 — fallback. Same as the historical default so existing
  // single-daemon installs are bit-for-bit identical.
  return DEFAULT_FALLBACK_PORT;
}

/**
 * Re-export the literal range for surfaces that want to tell the
 * user what to expect (e.g. settings page, error messages).
 */
export const COMPANION_PORT_RANGE = {
  start: PORT_RANGE_START,
  end: PORT_RANGE_END,
} as const;

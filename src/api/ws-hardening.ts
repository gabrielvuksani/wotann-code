/**
 * ws-hardening — WS gateway resilience helpers (hermes 585d677 + f98b5d0).
 *
 * Background: NousResearch/hermes-agent shipped two paired fixes in a single
 * 24-hour window:
 *   - 585d677: allow non-loopback WS origins when `--insecure` is set, so
 *     LAN-mode dev (TUI on laptop, daemon on home server) actually works.
 *   - f98b5d0: gateway systemd unit retries indefinitely with backoff
 *     instead of bailing after a fixed attempt count.
 *
 * This module ports the LOGIC ONLY — caller still owns the socket. Both
 * helpers are pure so they can be unit-tested without spinning up a real
 * WS server.
 *
 * Design notes:
 *   - `withInsecureWsAllowance` reads the env var ONCE per call. Centralizing
 *     this here avoids the ?? "ollama" class bug (Session 1 quality bar #1)
 *     where vendor-biased fallbacks scatter across the codebase.
 *   - `wsBackoff` returns a number (next sleep ms), never sleeps itself.
 *     Caller composes it with their preferred timer/scheduler. This keeps
 *     the helper testable without fake timers.
 *   - Jitter is full-jitter (Marc Brooker / AWS Architecture Blog) — uniform
 *     over [0, computed] — which empirically beats decorrelated jitter for
 *     gateway reconnect storms.
 *
 * Ported from: NousResearch/hermes-agent commits 585d677 and f98b5d0.
 */

// ── insecure WS allowance ────────────────────────────────

const INSECURE_WS_ENV = "WOTANN_ALLOW_INSECURE_WS" as const;

export interface InsecureWsAllowanceOptions {
  /** WS target URL. Caller already parsed/validated the scheme. */
  readonly target: string;
  /**
   * Override the env-var lookup. Tests pass `env: {}` to assert the
   * default-deny path; production callers omit this.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface InsecureWsAllowanceResult {
  /** Whether the target is permitted. */
  readonly allow: boolean;
  /** Reason for denial (or "loopback" / "insecure-allowed" on success). */
  readonly reason: string;
}

/**
 * Decide whether a WS target is permitted under the insecure-mode policy.
 *
 *   - Loopback (127.0.0.1, ::1, localhost) is ALWAYS allowed.
 *   - Non-loopback hosts are allowed only when `WOTANN_ALLOW_INSECURE_WS=1`.
 *   - The check is case-insensitive on the host portion and tolerates
 *     `ws://` and `wss://` schemes plus optional ports.
 */
export function withInsecureWsAllowance(
  opts: InsecureWsAllowanceOptions,
): InsecureWsAllowanceResult {
  const host = parseHost(opts.target);
  if (host === null) {
    return { allow: false, reason: "invalid-target" };
  }
  if (isLoopbackHost(host)) {
    return { allow: true, reason: "loopback" };
  }
  const env = opts.env ?? (typeof process !== "undefined" ? process.env : {});
  const flag = env[INSECURE_WS_ENV];
  if (flag === "1" || flag === "true") {
    return { allow: true, reason: "insecure-allowed" };
  }
  return { allow: false, reason: "non-loopback-blocked" };
}

function parseHost(target: string): string | null {
  if (typeof target !== "string" || target.length === 0) return null;
  try {
    const url = new URL(target);
    if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isLoopbackHost(host: string): boolean {
  if (host === "localhost") return true;
  if (host === "127.0.0.1" || host === "::1") return true;
  // IPv4 127.0.0.0/8 covers e.g. 127.0.0.2 — common in macOS test fixtures.
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  // WHATWG URL parser preserves the bracket-wrapping for IPv6 hostnames.
  if (host === "[::1]") return true;
  return false;
}

// ── retry-with-backoff ───────────────────────────────────

export interface WsBackoffOptions {
  /** Attempt counter, 1-indexed (the FIRST retry uses attempt=1). */
  readonly attempt: number;
  /** Base delay in ms. Recommended: 250–500. */
  readonly baseMs: number;
  /** Cap delay in ms. Recommended: 30_000. */
  readonly maxMs: number;
  /**
   * RNG hook for deterministic tests. Returns a value in [0, 1).
   * Defaults to `Math.random` in production.
   */
  readonly rng?: () => number;
}

/**
 * Compute the next backoff delay (ms) for an indefinite-retry loop.
 *
 * - Exponential growth: `baseMs * 2 ** (attempt - 1)`.
 * - Capped at `maxMs`.
 * - Full-jitter: uniform over `[0, capped]`.
 *
 * Returns a non-negative integer. Pure: identical inputs (with the same
 * `rng`) produce identical outputs.
 */
export function wsBackoff(opts: WsBackoffOptions): number {
  const attempt = Math.max(1, Math.floor(opts.attempt));
  const baseMs = Math.max(0, opts.baseMs);
  const maxMs = Math.max(baseMs, opts.maxMs);
  // Math.pow guards against overflow at large attempts (2^1024 = Infinity);
  // capping FIRST short-circuits the exponential before it explodes.
  const exponent = Math.min(attempt - 1, 30);
  const grown = baseMs * 2 ** exponent;
  const ceiling = Math.min(grown, maxMs);
  const rng = opts.rng ?? Math.random;
  const sample = Math.max(0, Math.min(1, rng()));
  return Math.floor(sample * ceiling);
}

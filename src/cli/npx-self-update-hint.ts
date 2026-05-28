/**
 * npx-self-update-hint — one-line nudge at startup when a wotann
 * binary is running from the `~/.npm/_npx/<hash>/` cache AND a newer
 * version is published on the npm registry.
 *
 * Background: `npx wotann` caches packages by name-hash for ~7 days.
 * When wotann ships a new version, users on the cached older copy
 * silently miss the fix until either (a) the cache expires, (b) they
 * `npx --yes -p wotann@latest wotann`, or (c) they install globally.
 * This module surfaces the upgrade path BEFORE the TUI mounts so the
 * stale-cache failure mode is self-explanatory.
 *
 * Design: pure functions where possible, dependency-injected network +
 * stderr for tests, short timeout (~1.5 s) so a slow registry never
 * blocks startup, swallow all errors (a hint is best-effort, never a
 * gate). Skip in CI/non-interactive contexts.
 */

import { request as httpsRequest } from "node:https";

export interface NpxUpdateHintOptions {
  readonly currentVersion: string;
  /** `__dirname` of the wotann install — used to detect npx cache path. */
  readonly currentDirname: string;
  /** Override the registry fetch (tests). */
  readonly fetchLatest?: (timeoutMs: number) => Promise<string | null>;
  /** Override the output sink (tests). */
  readonly stderr?: { write(s: string): unknown };
  /** Maximum time to wait for the registry call. */
  readonly timeoutMs?: number;
  /** Skip the hint entirely when CI=true (default: true). */
  readonly skipInCI?: boolean;
  /** Skip when env signals non-interactive (default: true). */
  readonly skipNonInteractive?: boolean;
}

/**
 * True iff the given directory path is inside an npm npx cache slot
 * (`~/.npm/_npx/<hash>/` on POSIX, `npm-cache\_npx\<hash>` on Windows).
 */
export function isRunningFromNpxCache(dirname: string): boolean {
  const normalized = dirname.replace(/\\/g, "/");
  return normalized.includes("/.npm/_npx/") || normalized.includes("/npm-cache/_npx/");
}

/**
 * Parse a dot-separated semver-ish version into numeric segments.
 * Non-numeric trailers (e.g. "-rc.1") are dropped — npm registry
 * "latest" tag points at stable releases so leading numeric segments
 * are enough for the "is current older than latest?" decision.
 */
function parseNumericVersionPrefix(v: string): readonly number[] {
  const trimmed = v.trim();
  const head = trimmed.split(/[-+]/)[0] ?? trimmed;
  return head.split(".").map((s) => {
    const n = Number.parseInt(s, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

/**
 * Returns `1` if `a > b`, `-1` if `a < b`, `0` if equal. Stable for
 * unequal-length segments (treats missing trailers as 0).
 */
export function compareVersions(a: string, b: string): number {
  const A = parseNumericVersionPrefix(a);
  const B = parseNumericVersionPrefix(b);
  const len = Math.max(A.length, B.length);
  for (let i = 0; i < len; i++) {
    const x = A[i] ?? 0;
    const y = B[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/**
 * GET https://registry.npmjs.org/wotann/latest with a hard timeout.
 * Returns the published version string, or `null` on any failure
 * (network error, non-JSON response, timeout, missing version field).
 * Never throws.
 */
export function fetchLatestWotannVersion(timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const req = httpsRequest(
      {
        host: "registry.npmjs.org",
        path: "/wotann/latest",
        method: "GET",
        headers: { "user-agent": "wotann-startup-check", accept: "application/json" },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            const body = Buffer.concat(chunks).toString("utf-8");
            const parsed = JSON.parse(body) as { version?: unknown };
            finish(typeof parsed.version === "string" ? parsed.version : null);
          } catch {
            finish(null);
          }
        });
        res.on("error", () => finish(null));
      },
    );
    req.on("error", () => finish(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
    req.end();
  });
}

const HINT_LINE = (current: string, latest: string): string =>
  `[wotann] You're running v${current} from the npx cache; v${latest} is available. ` +
  `Refresh with: npx --yes -p wotann@latest wotann\n`;

/**
 * Run the full hint sequence: detect cache path → fetch latest →
 * compare → optionally print. Never blocks longer than `timeoutMs`,
 * never throws, never gates the rest of the startup.
 *
 * Returns the printed hint string (for tests) or `null` if no hint
 * was printed.
 */
export async function printNpxUpgradeHint(opts: NpxUpdateHintOptions): Promise<string | null> {
  if ((opts.skipInCI ?? true) && process.env["CI"] === "true") return null;
  if ((opts.skipNonInteractive ?? true) && !process.stdout.isTTY) return null;
  if (!isRunningFromNpxCache(opts.currentDirname)) return null;
  const fetcher = opts.fetchLatest ?? fetchLatestWotannVersion;
  let latest: string | null;
  try {
    latest = await fetcher(opts.timeoutMs ?? 1500);
  } catch {
    return null;
  }
  if (latest === null) return null;
  if (compareVersions(opts.currentVersion, latest) >= 0) return null;
  const sink = opts.stderr ?? process.stderr;
  const line = HINT_LINE(opts.currentVersion, latest);
  try {
    sink.write(line);
  } catch {
    return null;
  }
  return line;
}

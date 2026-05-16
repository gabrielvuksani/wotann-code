/**
 * first-launch-state — persistence for the in-TUI first-launch tour.
 *
 * Writes `~/.wotann/first-launch.json` the FIRST time WOTANN's TUI
 * boots in a given workspace, so subsequent launches skip the tour.
 * A major version bump triggers a fresh tour (so a 0.5.x → 0.6.x or
 * 0.x.x → 1.x.x upgrade re-introduces the user to whatever changed)
 * BUT only if the file is older than 30 days — we don't want a
 * weekly point-release to nag people who already saw a tour two days
 * ago.
 *
 * Why a separate file (not part of the onboarding wizard's state)?
 *   - The wizard runs once per provider config; the tour is a
 *     UI-affordance walkthrough that needs to fire on the FIRST run
 *     of the TUI itself, regardless of whether the wizard has been
 *     completed before (e.g. user already had `WOTANN_API_KEY` set
 *     and skipped the wizard entirely).
 *   - Keeping it in its own file means a future "reset the tour"
 *     control can simply `rm ~/.wotann/first-launch.json` without
 *     unscrambling provider auth.
 *
 * ── Schema ────────────────────────────────────────────────────────
 *   { "firstLaunchAt": "<ISO-8601>", "version": "<semver>" }
 *
 * ── Quality bars ──────────────────────────────────────────────────
 *   - QB #13 env guard: every helper accepts a `homeDir` override so
 *     tests inject a tmp dir and never touch the real $HOME.
 *   - QB #7 per-mount state: no module-level caches; each call hits
 *     the filesystem fresh (the file is tiny, the call site is once
 *     per session, and caching invites stale-read bugs across
 *     concurrent processes).
 *   - QB #6 honest defaults: corrupt or unparseable file → treat as
 *     "never launched" and re-show the tour (better than silently
 *     swallowing the corruption forever).
 *   - QB #19 zombie-free: no exported symbol is dead-instantiated;
 *     both `isFirstLaunch` and `markLaunched` are called by
 *     FirstLaunchTour.tsx and (eventually) App.tsx mount.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** File name within `<homeDir>/.wotann/`. */
const STATE_FILE = "first-launch.json";

/** Re-trigger threshold: don't re-show within this many ms of last launch. */
const RE_TRIGGER_MIN_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Resolved version string used when stamping a fresh state file. We
 * read the bundle's own package.json at module load — same pattern
 * src/index.ts uses for `--version`. Falls back to `"0.0.0-unknown"`
 * when the package.json can't be located (e.g. test harness).
 */
const CURRENT_VERSION: string = (() => {
  try {
    // Module is at <root>/dist/cli/first-launch-state.js after build,
    // or <root>/src/cli/first-launch-state.ts under tsx. Either way
    // package.json is two levels up.
    //
    // Using `import.meta.url` is the correct ESM pattern but it
    // requires conversion. The package.json is read once at startup,
    // and a miss is non-fatal — we just fall back to a sentinel.
    const url = new URL("../../package.json", import.meta.url);
    const raw = readFileSync(url, "utf-8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version.length > 0
      ? pkg.version
      : "0.0.0-unknown";
  } catch {
    return "0.0.0-unknown";
  }
})();

/** Persisted shape — see file header. */
export interface FirstLaunchState {
  readonly firstLaunchAt: string;
  readonly version: string;
}

/** Build the canonical state file path for a given home directory. */
export function firstLaunchStatePath(homeDir?: string): string {
  const home = homeDir ?? homedir() ?? process.cwd();
  return join(home, ".wotann", STATE_FILE);
}

/**
 * Parse the major version from a semver string. Returns `null` when
 * the input is not parseable so callers can decide what to do (we
 * treat "unparseable" as "no major" — i.e. no bump trigger).
 */
export function parseMajor(version: string): number | null {
  const match = version.trim().match(/^v?(\d+)\./);
  if (!match || match[1] === undefined) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * Read the state file. Returns `null` when the file is missing,
 * unreadable, malformed JSON, or has the wrong shape — all of
 * which should be treated as "no recorded state".
 */
export function readFirstLaunchState(homeDir?: string): FirstLaunchState | null {
  const path = firstLaunchStatePath(homeDir);
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf-8").trim();
    if (raw.length === 0) return null;
    const parsed = JSON.parse(raw) as {
      firstLaunchAt?: unknown;
      version?: unknown;
    };
    if (typeof parsed.firstLaunchAt !== "string" || parsed.firstLaunchAt.length === 0) {
      return null;
    }
    if (typeof parsed.version !== "string" || parsed.version.length === 0) {
      return null;
    }
    return {
      firstLaunchAt: parsed.firstLaunchAt,
      version: parsed.version,
    };
  } catch {
    return null;
  }
}

/**
 * Options for `isFirstLaunch` — used by tests to inject a fixed
 * "now" so age-based assertions don't drift.
 */
export interface IsFirstLaunchOptions {
  readonly homeDir?: string;
  /** Override the current wall clock (ISO-8601 or epoch ms). */
  readonly now?: Date | number;
  /** Override the resolved current version (defaults to bundle pkg). */
  readonly currentVersion?: string;
}

/**
 * Decide whether the first-launch tour should fire.
 *
 * Returns `true` when ANY of these hold:
 *   - The state file does not exist (genuine first run).
 *   - The state file is corrupt / unreadable (treated as first run).
 *   - The stored `firstLaunchAt` is older than `RE_TRIGGER_MIN_AGE_MS`
 *     AND the major version has changed since then.
 *
 * Returns `false` otherwise. Note that a same-major-version upgrade
 * never re-triggers the tour, no matter how old the state is — the
 * tour is for *new* affordances, not for re-onboarding.
 */
export function isFirstLaunch(homeDirOrOptions?: string | IsFirstLaunchOptions): boolean {
  const opts: IsFirstLaunchOptions =
    typeof homeDirOrOptions === "string" ? { homeDir: homeDirOrOptions } : (homeDirOrOptions ?? {});

  const state = readFirstLaunchState(opts.homeDir);
  if (state === null) return true;

  const currentVersion = opts.currentVersion ?? CURRENT_VERSION;
  const storedMajor = parseMajor(state.version);
  const currentMajor = parseMajor(currentVersion);

  // Major-version bump branch — only fires after the cooldown window.
  if (storedMajor !== null && currentMajor !== null && storedMajor !== currentMajor) {
    const nowMs = (() => {
      if (opts.now instanceof Date) return opts.now.getTime();
      if (typeof opts.now === "number") return opts.now;
      return Date.now();
    })();
    const launchedAtMs = Date.parse(state.firstLaunchAt);
    if (Number.isFinite(launchedAtMs)) {
      const ageMs = nowMs - launchedAtMs;
      if (ageMs >= RE_TRIGGER_MIN_AGE_MS) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Options for `markLaunched` — used by tests to inject a deterministic
 * "now" and version so snapshot assertions are stable.
 */
export interface MarkLaunchedOptions {
  readonly homeDir?: string;
  /** ISO-8601 timestamp to write (defaults to `new Date().toISOString()`). */
  readonly now?: Date | string;
  /** Version to write (defaults to bundle pkg version). */
  readonly version?: string;
}

/**
 * Persist the first-launch marker. Creates `<homeDir>/.wotann/`
 * recursively if needed. Overwrites any existing state file (so
 * a major-version-bump retrigger refreshes the stamp on completion).
 *
 * Returns the path that was written so callers can log it.
 */
export function markLaunched(homeDirOrOptions?: string | MarkLaunchedOptions): {
  readonly path: string;
  readonly state: FirstLaunchState;
} {
  const opts: MarkLaunchedOptions =
    typeof homeDirOrOptions === "string" ? { homeDir: homeDirOrOptions } : (homeDirOrOptions ?? {});

  const path = firstLaunchStatePath(opts.homeDir);
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const nowIso = (() => {
    if (opts.now instanceof Date) return opts.now.toISOString();
    if (typeof opts.now === "string") return opts.now;
    return new Date().toISOString();
  })();

  const state: FirstLaunchState = {
    firstLaunchAt: nowIso,
    version: opts.version ?? CURRENT_VERSION,
  };

  writeFileSync(path, JSON.stringify(state, null, 2), { encoding: "utf-8" });
  return { path, state };
}

/**
 * Test-only accessor for the resolved bundle version — saves tests
 * from having to read package.json themselves.
 */
export function currentVersionForTests(): string {
  return CURRENT_VERSION;
}

/**
 * Re-trigger cooldown window in ms — exported so tests can reason
 * about boundary conditions without re-deriving the constant.
 */
export const RE_TRIGGER_WINDOW_MS: number = RE_TRIGGER_MIN_AGE_MS;

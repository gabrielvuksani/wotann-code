/**
 * /hooks browser — introspection surface for HookEngine fires
 * (Port from codex commits 93d53f65, d5547948, 8f3c06cc).
 *
 * Background: WOTANN's `HookResult.contextPrefix` channel runs hooks
 * but offers no "what just fired" surface. Users see hook effects
 * (rejections, modified prompts) but can't audit the order or
 * payload sizes. codex's `/hooks` browser TUI showed the user every
 * fire in real time and let them toggle individual hooks live.
 *
 * This module provides the storage and toggle primitives. The actual
 * CLI rendering is wired into `wotann hooks list` / `wotann hooks
 * toggle` in src/index.ts.
 *
 * Design constraints:
 *   - QB#3 honest stub: when no hooks have fired, listFiredHooks
 *     returns []. When the enablement file is missing, every hook
 *     is treated as ENABLED — opt-out, not opt-in.
 *   - QB#7 per-call: every read goes to disk. No module-global
 *     cache of enablement state. Multiple concurrent callers see a
 *     consistent view because writes are atomic via tmp+rename.
 *   - File mode 0o600 (matches ~/.claude/credentials.json pattern).
 */

import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * One row in the fire-history. Captured at the call site (the hook
 * engine pushes into this log via `recordHookFire` below). Ordered
 * append-only so `listFiredHooks` is just a tail.
 */
export interface HookFireRecord {
  readonly sessionId: string;
  readonly hookName: string;
  readonly event: string;
  readonly timestamp: number;
  /** Length of the contextPrefix this fire returned (0 if none). */
  readonly contextPrefixLength: number;
  /** Error message if the hook threw — omitted on success. */
  readonly error?: string;
}

/**
 * Map of hook-name -> enabled. Absent entries mean enabled (opt-out).
 */
export type HookEnablementMap = Readonly<Record<string, boolean>>;

/**
 * Result of a toggle. Returned to CLI so it can render the new state.
 */
export interface ToggleResult {
  readonly hookName: string;
  readonly enabled: boolean;
  readonly persistedTo: string;
}

const ENABLEMENT_FILENAME = "hook-enablement.json";
const FIRES_FILENAME = "hook-fires.jsonl";
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/**
 * Resolve the directory holding hook-browser state. Override-able
 * through the `home` arg so tests can stub without touching $HOME.
 */
export function resolveHookBrowserDir(home: string = homedir()): string {
  return join(home, ".wotann");
}

function enablementPath(home?: string): string {
  return join(resolveHookBrowserDir(home), ENABLEMENT_FILENAME);
}

function firesPath(home?: string): string {
  return join(resolveHookBrowserDir(home), FIRES_FILENAME);
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
}

/**
 * Append a fire record. Newline-delimited JSON so the file can grow
 * append-only without a rewrite. The CLI tails the last N lines.
 *
 * Failures (e.g. read-only filesystem) are silently ignored — fire
 * history is observability, never load-bearing. Throwing here would
 * crash the agent.
 */
export async function recordHookFire(
  record: HookFireRecord,
  options?: { readonly home?: string },
): Promise<void> {
  const home = options?.home;
  try {
    await ensureDir(resolveHookBrowserDir(home));
    const line = JSON.stringify(record) + "\n";
    await fs.appendFile(firesPath(home), line, { mode: FILE_MODE });
  } catch {
    // intentional swallow — observability is best-effort
  }
}

/**
 * Read the most recent N fire records for a session. Defaults to
 * the last 50 — enough for an interactive listing without reading
 * a 100MB log file in production.
 *
 * Returns `[]` (honest empty) if the file doesn't exist or contains
 * only invalid lines. Never throws on malformed JSONL — corrupt
 * records are skipped with no visible error.
 */
export async function listFiredHooks(
  sessionId: string,
  options?: { readonly limit?: number; readonly home?: string },
): Promise<ReadonlyArray<HookFireRecord>> {
  const home = options?.home;
  const limit = options?.limit ?? 50;

  let raw: string;
  try {
    raw = await fs.readFile(firesPath(home), "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return [];
    throw err;
  }

  const matched: HookFireRecord[] = [];
  const lines = raw.split("\n");
  for (const line of lines) {
    if (line.length === 0) continue;
    try {
      const parsed = JSON.parse(line) as Partial<HookFireRecord>;
      if (
        typeof parsed.sessionId === "string" &&
        typeof parsed.hookName === "string" &&
        typeof parsed.event === "string" &&
        typeof parsed.timestamp === "number" &&
        typeof parsed.contextPrefixLength === "number"
      ) {
        if (parsed.sessionId !== sessionId) continue;
        matched.push({
          sessionId: parsed.sessionId,
          hookName: parsed.hookName,
          event: parsed.event,
          timestamp: parsed.timestamp,
          contextPrefixLength: parsed.contextPrefixLength,
          ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
        });
      }
    } catch {
      // skip corrupt line
    }
  }

  // Tail. Newest last is conventional for fire-logs (chronological).
  if (matched.length <= limit) return matched;
  return matched.slice(matched.length - limit);
}

/**
 * Load the enablement map. Returns an empty map if the file is
 * missing or corrupt — caller treats absent keys as enabled.
 *
 * Per QB#7: this reads from disk every call. The file is small
 * (one boolean per hook) so the cost is dominated by a single
 * read syscall. Caching would create staleness across processes.
 */
export async function getHookEnablementState(options?: {
  readonly home?: string;
}): Promise<HookEnablementMap> {
  const home = options?.home;
  let raw: string;
  try {
    raw = await fs.readFile(enablementPath(home), "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return Object.freeze({});
    throw err;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Object.freeze({});
    }
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return Object.freeze(out);
  } catch {
    return Object.freeze({});
  }
}

/**
 * Convenience: is THIS hook enabled? Treats unknown / absent as
 * enabled (opt-out semantics).
 */
export async function isHookEnabled(
  hookName: string,
  options?: { readonly home?: string },
): Promise<boolean> {
  const map = await getHookEnablementState(options);
  const value = map[hookName];
  return value !== false;
}

/**
 * Atomically toggle a hook's enabled flag. Writes via tmp+rename so
 * a concurrent reader either sees the old map or the new map, never
 * a partial JSON.
 *
 * The file is written with mode 0o600 (owner-only) — toggling hooks
 * is a security-sensitive operation (e.g. disabling secret-scanner)
 * and the file should not be world-readable.
 */
export async function toggleHookEnablement(
  name: string,
  enabled: boolean,
  options?: { readonly home?: string },
): Promise<ToggleResult> {
  const home = options?.home;
  const dir = resolveHookBrowserDir(home);
  await ensureDir(dir);

  const current = await getHookEnablementState({ home });
  const next: Record<string, boolean> = { ...current, [name]: enabled };
  const path = enablementPath(home);
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;

  await fs.writeFile(tmp, JSON.stringify(next, null, 2) + "\n", { mode: FILE_MODE });
  // chmod again in case the umask masked the create-mode bits.
  await fs.chmod(tmp, FILE_MODE);
  await fs.rename(tmp, path);

  return { hookName: name, enabled, persistedTo: path };
}

/**
 * Convenience for tests: clear the fire log so a test scenario
 * starts from a known empty state. Production code never calls this.
 */
export async function clearHookFireLog(options?: { readonly home?: string }): Promise<void> {
  const home = options?.home;
  try {
    await fs.unlink(firesPath(home));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
  }
}

/**
 * Path accessor exposed for the CLI so the `wotann hooks list` and
 * `wotann hooks toggle` subcommands can show users where state is
 * persisted. Useful for debugging "why isn't my toggle taking?"
 */
export function describeHookBrowserPaths(options?: { readonly home?: string }): {
  readonly enablement: string;
  readonly fires: string;
  readonly directory: string;
} {
  const home = options?.home;
  const directory = resolveHookBrowserDir(home);
  return {
    directory,
    enablement: enablementPath(home),
    fires: firesPath(home),
  };
}

/**
 * Reserved for future use: ensure the parent directory for the
 * fires log exists so callers in cold-start scenarios don't fail
 * on the first append. Kept exported so the CLI can pre-warm.
 */
export async function ensureHookBrowserReady(options?: { readonly home?: string }): Promise<void> {
  const home = options?.home;
  await ensureDir(resolveHookBrowserDir(home));
  const fp = firesPath(home);
  try {
    await fs.access(fp);
  } catch {
    await fs.writeFile(fp, "", { mode: FILE_MODE });
  }
}

/**
 * Re-export to make it explicit which directory holds the state.
 */
export { dirname };

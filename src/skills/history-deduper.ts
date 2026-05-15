/**
 * history-deduper — prevents thrashing on the same task in tight loops.
 *
 * Ported from GenericAgent's `autonomous_operation_sop.md` rule
 * "不连续两次选相同子任务" (do not pick the same subtask twice in a
 * row). The upstream check is informal — the model is told to look at
 * `history.txt` before choosing the next task. This module makes the
 * check mechanical: a thin persistence layer over a recent-task ring
 * buffer, queried via `hasRecentDuplicate(key, windowSize)`.
 *
 * Dedupe-window semantics:
 *   - `windowSize = 3` means "the same task cannot appear 3 times in
 *     the last 3 recorded entries" — i.e. don't run the same task 3
 *     times back-to-back. This is the WOTANN default.
 *   - Smaller windows are more permissive (rapid retries are OK).
 *   - Larger windows are stricter (long quarantine on each task).
 *
 * The choice of "last N entries match the task" — rather than "task
 * appears anywhere in last N" — matches the upstream "consecutive
 * repetition" rule. A task that ran once, ran something else, then
 * runs again is NOT a duplicate; only a tight loop is.
 *
 * Persistence:
 *   - File: `<WOTANN_HOME>/loop-history.json`
 *   - Shape: `{ "version": 1, "entries": [{ "taskKey": string,
 *     "timestamp": string }] }`
 *   - Max entries kept on disk: 128 (ring buffer — older entries are
 *     evicted on each `record()` call). Keeps the file bounded.
 *   - Atomic-friendly: writes go through `writeFileSync` with the
 *     standard "write whole file" pattern. Acceptable here because
 *     the file is < 16 KB and the deduper is not a hot-path writer.
 *
 * Quality bars honoured:
 *   - QB #6  honest stubs: a corrupt or missing file is recoverable —
 *     `hasRecentDuplicate` returns `false` (default to permissive) and
 *     `record` rebuilds the file from scratch. Distinct from a true
 *     IO failure on `record`, which propagates the error.
 *   - QB #7  per-call state: the helper resolves `WOTANN_HOME` on every
 *     call. Tests can mutate `process.env.WOTANN_HOME` between
 *     instances and the next instance sees the new value.
 *   - QB #13 env guard: the `WOTANN_HOME` lookup goes through
 *     `resolveWotannHome()` so the override behaviour is identical to
 *     the rest of the codebase.
 *   - QB #14 commit-claim verification: every method (load, record,
 *     dedupe window, corrupt-file recovery) has a real-code-path test.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

/**
 * File basename inside `<WOTANN_HOME>`. Exposed so tests can assert the
 * canonical path without re-encoding the string.
 */
export const HISTORY_FILE_NAME = "loop-history.json";

/**
 * Default size of the dedupe window — match the SOP's "two times in a
 * row" intent by treating 3 consecutive identical entries as the
 * threshold for blocking.
 */
export const DEFAULT_WINDOW_SIZE = 3;

/**
 * Maximum entries retained on disk. Older entries are dropped (FIFO).
 * 128 is large enough to never accidentally lose a real recent task
 * even across long sessions, and small enough that the file stays
 * under 16 KB.
 */
const MAX_PERSISTED_ENTRIES = 128;

/**
 * On-disk schema version. Bumped only on incompatible shape changes.
 */
const SCHEMA_VERSION = 1;

interface HistoryEntry {
  readonly taskKey: string;
  readonly timestamp: string;
}

interface HistoryFile {
  readonly version: number;
  readonly entries: readonly HistoryEntry[];
}

/**
 * Resolve the on-disk path. Re-reads env on every call (QB #7).
 */
function resolveHistoryPath(): string {
  return resolveWotannHomeSubdir(HISTORY_FILE_NAME);
}

/**
 * Load and parse the history file. Returns an empty list on any of:
 *   - file does not exist
 *   - file is not valid JSON
 *   - JSON does not match the schema (missing fields, wrong types)
 *   - schema version mismatch
 *
 * The "lenient on read, strict on write" stance follows the existing
 * WOTANN convention for state files — a corrupt history must never
 * crash the agent loop, but the next write replaces the corruption
 * with a clean file.
 */
function loadEntries(path: string): readonly HistoryEntry[] {
  if (!existsSync(path)) return [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const obj = parsed as Partial<HistoryFile>;
  if (obj.version !== SCHEMA_VERSION) return [];
  if (!Array.isArray(obj.entries)) return [];
  // Reject malformed entries quietly — they're indistinguishable from
  // corrupt JSON for the purposes of this module.
  const clean: HistoryEntry[] = [];
  for (const entry of obj.entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Partial<HistoryEntry>;
    if (typeof e.taskKey !== "string") continue;
    if (typeof e.timestamp !== "string") continue;
    clean.push({ taskKey: e.taskKey, timestamp: e.timestamp });
  }
  return clean;
}

/**
 * Write the full entries list back to disk. Creates the parent
 * directory if absent (mirrors how the rest of WOTANN treats
 * `<WOTANN_HOME>`). Returns nothing; throws on hard IO failure so
 * callers can decide whether to retry.
 */
function persistEntries(path: string, entries: readonly HistoryEntry[]): void {
  const parent = dirname(path);
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true });
  }
  // Cap to MAX_PERSISTED_ENTRIES, keeping the most recent entries.
  const capped =
    entries.length > MAX_PERSISTED_ENTRIES
      ? entries.slice(entries.length - MAX_PERSISTED_ENTRIES)
      : entries;
  const payload: HistoryFile = {
    version: SCHEMA_VERSION,
    entries: capped,
  };
  writeFileSync(path, JSON.stringify(payload, null, 2), { encoding: "utf-8" });
}

/**
 * Tracks recent task executions and detects thrashing loops by
 * checking whether the same task has run too many times in a row.
 *
 * Each instance reads/writes a single JSON file under `WOTANN_HOME`.
 * Two parallel instances will race on writes; that is acceptable here
 * because the deduper is advisory — the worst case is that one
 * `record()` call overwrites another's, losing one entry. The
 * agent-loop scheduler is single-threaded in practice.
 *
 * Usage:
 *
 *   const deduper = new HistoryDeduper();
 *   if (deduper.hasRecentDuplicate("scan-repo", 3)) {
 *     // skip — we just ran this twice
 *   } else {
 *     deduper.record("scan-repo");
 *     // ... run the task
 *   }
 */
export class HistoryDeduper {
  /**
   * Returns `true` if the last `windowSize` recorded entries are ALL
   * `taskKey`. Returns `false` if any of:
   *   - fewer than `windowSize` entries are recorded
   *   - any of the last `windowSize` entries is a different key
   *   - the file is missing or unparseable
   *
   * A `windowSize` of 0 or 1 is treated as "no dedupe" (always false),
   * because the smallest meaningful threshold is 2 consecutive
   * identical entries.
   */
  hasRecentDuplicate(taskKey: string, windowSize: number = DEFAULT_WINDOW_SIZE): boolean {
    if (typeof taskKey !== "string" || taskKey.length === 0) return false;
    if (!Number.isFinite(windowSize) || windowSize < 2) return false;
    const path = resolveHistoryPath();
    const entries = loadEntries(path);
    if (entries.length < windowSize) return false;
    const tail = entries.slice(entries.length - windowSize);
    for (const entry of tail) {
      if (entry.taskKey !== taskKey) return false;
    }
    return true;
  }

  /**
   * Append a new task execution to the history. Auto-creates the
   * parent directory and the file if absent. Throws on hard IO
   * failure; the caller can decide whether to retry.
   */
  record(taskKey: string): void {
    if (typeof taskKey !== "string" || taskKey.length === 0) {
      throw new Error("history-deduper: taskKey must be a non-empty string");
    }
    const path = resolveHistoryPath();
    const entries = loadEntries(path);
    const next: HistoryEntry[] = [...entries, { taskKey, timestamp: new Date().toISOString() }];
    persistEntries(path, next);
  }

  /**
   * Return the recorded entries (most recent last). Useful for
   * debugging, tests, and UIs that want to display "what just ran".
   * Returns a fresh array; callers can mutate without affecting state.
   */
  entries(): readonly HistoryEntry[] {
    const path = resolveHistoryPath();
    return loadEntries(path);
  }
}

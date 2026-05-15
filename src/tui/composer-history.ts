/**
 * Composer history — ported from Hmbown/DeepSeek-TUI's `composer_history.rs`
 * (crates/tui/src/composer_history.rs).
 *
 * WHAT: Cross-session composer input history. Persists user-typed prompts to
 *   `~/.wotann/composer-history.txt` so pressing Up-arrow at the composer
 *   recalls submissions from previous sessions, not just the current one.
 *   One entry per line, oldest first.
 *
 * WHY: A composer that forgets every prompt the moment the session ends
 *   actively destroys the user's working memory. Persisting the history
 *   means recurring prompts ("run the build", "show me the diff", a specific
 *   debugging incantation) survive across restarts. The cap keeps the file
 *   small (≤200 KB at 1000 entries × ≤200 chars/entry).
 *
 * WHERE: Wire from the TUI composer's keyboard handler. On submit, call
 *   `history.add(entry)`. On Up-arrow, call `previous()` and render the
 *   returned string into the composer buffer. On Down-arrow, call `next()`.
 *
 * HOW: In-memory ring (capped at 1000 entries via FIFO eviction) backed by
 *   a plaintext file. Slash-commands (entries starting with `/`) and
 *   whitespace-only inputs are skipped — they pollute recall and the slash
 *   menu already covers them. Consecutive duplicates are also deduped so
 *   repeated submission of the same prompt doesn't bloat the file.
 *
 * Cursor model (matches readline / bash):
 *   - `previous()` walks one step toward the oldest entry. Returns the
 *     newest entry on first call, the next-older on the second, and so on.
 *   - `next()` walks one step toward the newest. Returns `undefined` once
 *     past the newest (so the composer can clear the buffer).
 *   - `add()` resets the cursor to "just past the newest" so the next
 *     `previous()` returns the entry that was just added.
 *   - `reset()` puts the cursor in the same "just past the newest" state
 *     without modifying entries.
 *
 * Persistence is best-effort — failures are swallowed because composer
 * history is a UX nicety, not a correctness concern.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Hard cap on persisted history. Keeps the file under ~200 KB. */
export const MAX_HISTORY_ENTRIES = 1000;

/** Default history file path (~/.wotann/composer-history.txt). */
export function defaultComposerHistoryPath(): string {
  return join(homedir(), ".wotann", "composer-history.txt");
}

/**
 * `ComposerHistory` keeps in-memory entries in append-only order (oldest
 * first) and persists them to a flat text file. It is NOT shared between
 * processes safely; the read/write pattern is "load once on construction,
 * rewrite-on-add". If a second process appends concurrently the last
 * writer wins.
 */
export class ComposerHistory {
  private readonly path: string;
  private entries: string[];
  /**
   * Cursor for `previous` / `next`. Invariant:
   *   `cursor === entries.length` ⇒ "just past the newest entry"
   *   `cursor in [0, entries.length)` ⇒ pointing at that entry
   */
  private cursor: number;

  constructor(path: string = defaultComposerHistoryPath()) {
    this.path = path;
    this.entries = loadEntries(path);
    this.cursor = this.entries.length;
  }

  /**
   * Append an entry to history. Skips slash-commands and pure-whitespace
   * inputs. Dedupes consecutive duplicates so repeated submission of the
   * same prompt doesn't bloat the file. Resets the cursor to "just past
   * the newest entry" so the next `previous()` returns the just-added one.
   *
   * Best-effort persistence — any I/O error is swallowed. The in-memory
   * state is always consistent regardless of disk outcome.
   */
  add(entry: string): void {
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.startsWith("/")) {
      this.cursor = this.entries.length;
      return;
    }
    const last = this.entries.length > 0 ? this.entries[this.entries.length - 1] : undefined;
    if (last === trimmed) {
      this.cursor = this.entries.length;
      return;
    }

    this.entries = [...this.entries, trimmed];
    if (this.entries.length > MAX_HISTORY_ENTRIES) {
      // FIFO eviction — newest entries survive, oldest are pruned.
      const excess = this.entries.length - MAX_HISTORY_ENTRIES;
      this.entries = this.entries.slice(excess);
    }
    this.cursor = this.entries.length;
    this.persist();
  }

  /**
   * Walk one step toward the oldest entry. Returns the entry the cursor
   * lands on, or `undefined` if there's no older entry.
   *
   * First call (cursor at `entries.length`) returns the newest entry.
   * Subsequent calls return progressively older entries. Once at the
   * oldest, further calls clamp and return that oldest entry again.
   */
  previous(): string | undefined {
    if (this.entries.length === 0) return undefined;
    if (this.cursor > 0) this.cursor -= 1;
    return this.entries[this.cursor];
  }

  /**
   * Walk one step toward the newest entry. Returns the entry the cursor
   * lands on, or `undefined` if there's no newer entry (cursor moved past
   * the newest — the composer should clear its buffer).
   */
  next(): string | undefined {
    if (this.entries.length === 0) return undefined;
    if (this.cursor >= this.entries.length - 1) {
      // Already at or past the newest entry — moving forward exits history.
      this.cursor = this.entries.length;
      return undefined;
    }
    this.cursor += 1;
    return this.entries[this.cursor];
  }

  /** Reset the cursor to "just past the newest entry" without modifying entries. */
  reset(): void {
    this.cursor = this.entries.length;
  }

  /** Snapshot of all entries, oldest first. Returns a fresh array (immutable). */
  getAll(): readonly string[] {
    return [...this.entries];
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const payload = this.entries.length > 0 ? this.entries.join("\n") + "\n" : "";
      writeFileSync(this.path, payload, "utf8");
    } catch {
      // Best-effort — UX nicety, not correctness.
    }
  }
}

/**
 * Read the persisted history into memory. Returns an empty array if the
 * file doesn't exist or can't be parsed — this is best-effort.
 *
 * Exposed for tests and for callers that want to peek at the history
 * without constructing a `ComposerHistory` instance.
 */
export function loadEntries(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    const raw = readFileSync(path, "utf8");
    return raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

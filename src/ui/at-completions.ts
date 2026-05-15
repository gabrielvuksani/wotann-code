/**
 * `@`-mention completion engine — opencode/codex-style file picker for
 * the TUI composer.
 *
 * Reuses `context-references.ts:getCompletions` for the actual
 * filesystem walk; this module adds the missing layer the popup needs:
 *   1. Token extraction — find the `@partial` token under the cursor.
 *   2. Reduction — collapse `@file:src/...` suggestions to a flat list
 *      the popup can render row-by-row.
 *   3. Inline insertion — given a chosen completion, splice it back
 *      into the prompt at the right position.
 *
 * Pure of (cursor, workingDir, value) — no side effects, no I/O beyond
 * delegating to getCompletions.
 */

import { getCompletions } from "./context-references.js";

export interface AtMatch {
  /** The completion string, including the leading "@". */
  readonly completion: string;
  /** Short label shown in the popup (everything after the `@type:` prefix). */
  readonly label: string;
  /** Optional one-line description (e.g. file size, modification hint). */
  readonly description?: string;
}

export interface AtTokenInfo {
  /** Start index of the `@` character in the prompt value. */
  readonly start: number;
  /** End index (exclusive) of the current token in the prompt value. */
  readonly end: number;
  /** The full token including the leading `@`, e.g. `@file:src/foo`. */
  readonly token: string;
}

/**
 * Locate the active `@`-token under the cursor. Walks back from `cursor`
 * to find a `@` that:
 *   - Sits at start-of-string OR is preceded by whitespace.
 *   - Has only non-whitespace, non-special chars between it and cursor.
 *
 * Returns null when no token is active (cursor outside any `@...` span).
 */
export function findAtToken(value: string, cursor: number): AtTokenInfo | null {
  if (cursor < 0 || cursor > value.length) return null;

  // Walk back from cursor to find a potential `@`.
  let at = -1;
  for (let i = cursor - 1; i >= 0; i--) {
    const ch = value[i];
    if (ch === "@") {
      // Must be at start OR preceded by whitespace.
      if (i === 0 || /\s/.test(value[i - 1] ?? "")) {
        at = i;
        break;
      }
      // Embedded `@` (e.g. inside `foo@bar.com`) — not a mention.
      return null;
    }
    // Whitespace between cursor and `@` cancels the search.
    if (ch === undefined || /\s/.test(ch)) {
      return null;
    }
  }

  if (at < 0) return null;

  // Token spans from `@` to the cursor — narrowing as the user types.
  // We do NOT extend past the cursor; that would keep matching against
  // stale chars after the caret and break mid-token completion.
  const end = cursor;

  return {
    start: at,
    end,
    token: value.slice(at, end),
  };
}

/**
 * Produce AtMatch rows for the popup. Empty array means no popup.
 */
export function atMatches(value: string, cursor: number, workingDir: string): readonly AtMatch[] {
  const info = findAtToken(value, cursor);
  if (info === null) return [];

  const raw = getCompletions(info.token, workingDir);
  if (raw.length === 0) return [];

  const rows: AtMatch[] = [];
  for (const completion of raw) {
    // Strip the `@type:` prefix for the label so the popup is dense.
    const colon = completion.indexOf(":");
    const label = colon > 0 ? completion.slice(colon + 1) : completion;
    // Empty label (just `@type:`) means "select a category"; show the
    // type itself.
    rows.push({
      completion,
      label: label.length > 0 ? label : completion,
    });
  }
  return rows;
}

/**
 * Splice the chosen completion back into the prompt at the token's
 * location. Returns the new value + the new cursor position (right
 * after the completion).
 */
export function applyAtCompletion(
  value: string,
  cursor: number,
  completion: string,
): { readonly value: string; readonly cursor: number } {
  const info = findAtToken(value, cursor);
  if (info === null) {
    // No active token — fallback to appending the completion at the
    // cursor, which is the same shape as a manual paste.
    return {
      value: value.slice(0, cursor) + completion + value.slice(cursor),
      cursor: cursor + completion.length,
    };
  }
  const before = value.slice(0, info.start);
  // If the cursor stopped mid-token (e.g. user typed `@fi` and the rest
  // is `_remaining`), we still want to splice over the entire token —
  // not just the part before the cursor. Find the trailing edge.
  let after = value.slice(info.end);
  if (after.length > 0 && !/^\s/.test(after)) {
    // The cursor was mid-token; consume the rest of the token (until
    // whitespace) so the insertion replaces the whole word.
    const tail = after.match(/^\S+/);
    if (tail) after = after.slice(tail[0].length);
  }
  // Append a trailing space so the user can keep typing — but only when
  // the very next char isn't already whitespace, else we'd double-space.
  const needsTrailingSpace = !/^\s/.test(after);
  const insert = completion + (needsTrailingSpace ? " " : "");
  // When the trailing space already exists in `after`, advance the
  // cursor past it so the next keystroke lands BEHIND it (matches the
  // editing intuition every test in the world has).
  const advancePastExistingSpace = !needsTrailingSpace ? 1 : 0;
  return {
    value: before + insert + after,
    cursor: before.length + insert.length + advancePastExistingSpace,
  };
}

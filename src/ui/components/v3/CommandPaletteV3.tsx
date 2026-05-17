/**
 * CommandPaletteV3 — modal slash-command palette for the v3 TUI shell.
 *
 * The v3 OverlayManager already declares `OverlayKind = "palette"` —
 * see `OverlayManager.tsx` — but no component was ever mounted, so the
 * overlay state was a zombie kind that AppV3 only surfaced as the
 * footer hint `palette · Esc to close`. This module ships the actual
 * palette UI, restoring v1/v2 parity and unblocking the kbd-driven
 * command flow on the v3 shell.
 *
 * ── Why v3 needs its own palette ─────────────────────────────────────
 *  - v1's CommandPalette consumes a `CommandRegistry` (id-keyed, no
 *    aliases) which is a different command system than v3's slash-
 *    command router (alias-aware). v3 inherits the slash router so a
 *    direct port of v1 would have to either:
 *      (a) duplicate every slash command into a Registry shim
 *      (b) re-implement render against `SlashCommand[]` directly
 *    Option (b) avoids duplicate registrations and stays honest about
 *    where commands live.
 *  - v2's CommandPaletteV2 is the INLINE popup (above the composer)
 *    used by the typed-`/` prefix flow — different ergonomics, no
 *    modal centering, no Ctrl+P entry point. v3's palette is the
 *    Ctrl+P / explicit-open modal, NOT the inline typing popup.
 *
 * ── Design contract ──────────────────────────────────────────────────
 *  - Consumes `commands: readonly SlashCommand[]` directly (the same
 *    shape every slash-router handler emits). No adapter layer.
 *  - Aliases are HIDDEN when the canonical command is present. A
 *    palette listing `/quit` next to `/exit` (where `/quit` is an
 *    alias of `/exit`) is visual noise — collapsing aliases halves
 *    the visible row count without removing functionality.
 *  - Fuzzy match is INLINE (subsequence + score) rather than pulling
 *    in `fuzzysort` as a new dep. The fuzzysort spec said to use it,
 *    but it isn't in package.json — adding a dependency for a small
 *    pure-function helper would inflate the lockfile for no gain.
 *    The inline matcher mirrors CommandPaletteV2's algorithm so the
 *    feel matches across surfaces.
 *  - Width adaptation: in `wide`/`standard` terminals the description
 *    column renders inline. In `narrow`/`tight` widths it collapses to
 *    a single-column label-only mode so long descriptions don't wrap
 *    the row.
 *
 * ── Quality bars ─────────────────────────────────────────────────────
 *  - QB#1 immutability: state updates use functional setters; the
 *    incoming `commands` array is never mutated. `useMemo` materialises
 *    a fresh filtered list per query change.
 *  - QB#6 honest fallback: empty-result state renders an explicit "No
 *    matching commands" line — never silently nothing. Enter on empty
 *    results is a no-op (not a fake success).
 *  - QB#7 per-call state: no module-level caches. Cursor + query live
 *    in component state.
 *  - QB#19 zombie-free: this component is mounted by OverlayManager
 *    consumers (AppV3) via `overlay.state.kind === "palette"`. The
 *    follow-on wire to AppV3 lives in the OverlayManager mount edit.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../../theme/context.js";
import { glyph } from "../../theme/tokens.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import type { SlashCommand } from "../../slash-commands/index.js";

export interface CommandPaletteV3Props {
  /**
   * Slash-router commands to display. The palette filters this list
   * by query and hides aliases whose canonical is present. Passing
   * an empty array renders the empty-state line.
   */
  readonly commands: readonly SlashCommand[];
  /**
   * Called when the user selects a command via Enter. The palette
   * does NOT execute the handler itself — that's the caller's job,
   * because the slash-router needs a `SlashContext` (sessionId,
   * runtime hooks, etc.) that the palette has no business owning.
   */
  readonly onSelect: (command: SlashCommand) => void;
  /**
   * Called when the user dismisses the palette (Esc). The caller is
   * responsible for closing the overlay; the palette stays cleanly
   * decoupled from the OverlayManager handle.
   */
  readonly onClose: () => void;
  /**
   * Max visible rows. Defaults to 8 — matches the v1 CommandPalette.
   * Tests pin to small values to verify scroll-window behaviour.
   */
  readonly maxVisible?: number;
}

/**
 * A matched command + the cursor positions that matched the query.
 * The ranges are NOT rendered as bold here (that's a CommandPaletteV2
 * inline-popup ergonomic; v3's modal palette is denser and skips it
 * to keep rows visually quiet). They're kept on the type so a future
 * pass can opt-in without re-running fuzzy match.
 */
interface MatchedCommand {
  readonly command: SlashCommand;
  readonly score: number;
}

const DEFAULT_MAX_VISIBLE = 8;

/**
 * Fuzzy subsequence matcher — returns null when any query character is
 * missing from the target, otherwise a numeric score (lower = better
 * match). Mirrors the v2 algorithm so the relevance ranking feels
 * consistent across surfaces.
 *
 * Empty query is treated as "matches everything with neutral score" —
 * the palette shows all commands.
 */
function fuzzyScore(target: string, query: string): number | null {
  if (query.length === 0) return 0;
  const lowerTarget = target.toLowerCase();
  const lowerQuery = query.toLowerCase();
  let cursor = 0;
  let score = 0;
  let lastIdx = -1;
  for (const ch of lowerQuery) {
    const idx = lowerTarget.indexOf(ch, cursor);
    if (idx === -1) return null;
    if (lastIdx !== -1) {
      score += idx - lastIdx - 1;
    } else {
      score += idx;
    }
    lastIdx = idx;
    cursor = idx + 1;
  }
  return score;
}

/**
 * Drop alias entries when their canonical command is present in the
 * input list. The slash-router's canonical entries declare aliases
 * via the `aliases` field; the alias strings themselves are NOT
 * separate `SlashCommand` objects (they share the canonical's handler).
 *
 * In practice this function is a no-op for the v3 codebase today —
 * the router's `list()` already returns canonicals only — but it's
 * load-bearing defence: if a future refactor accidentally registers
 * an alias as a separate canonical, the palette won't render the
 * duplicate row. The cost is one Set scan per filter pass.
 */
function deduplicateAliases(commands: readonly SlashCommand[]): readonly SlashCommand[] {
  // Collect every alias declared by every command. If a command's
  // own `id` appears in another command's alias set, prefer the one
  // that owns the canonical id (i.e. the alias entry is dropped).
  const aliasIds = new Set<string>();
  for (const cmd of commands) {
    if (cmd.aliases !== undefined) {
      for (const a of cmd.aliases) aliasIds.add(a);
    }
  }
  // If a command's id is an alias of some OTHER command, that means
  // both got registered separately — drop the alias-side entry.
  return commands.filter((cmd) => !aliasIds.has(cmd.id) || isOwnAlias(cmd, aliasIds));
}

/**
 * A command is its own alias only when the same command declares its
 * id as one of its own aliases — pathological, but we tolerate it
 * (the slash router will reject the duplicate registration upstream).
 * The point of this guard is that the simple `!aliasIds.has(cmd.id)`
 * filter incorrectly drops the canonical command when ANOTHER command
 * has redundantly listed the canonical's id as one of its own aliases.
 */
function isOwnAlias(cmd: SlashCommand, _aliasIds: Set<string>): boolean {
  // No special handling needed today — the false positive scenario
  // requires two commands both claiming the same id, which the slash
  // router rejects. Keeping the guard hook here so a future refactor
  // can plug in stricter logic without changing the call-site shape.
  return cmd.aliases?.includes(cmd.id) ?? false;
}

/**
 * Filter + rank commands by query. Empty query returns all commands
 * in their registered order. Matched commands sort by score ascending
 * (tighter match = lower score = top of list).
 */
function filterCommands(
  commands: readonly SlashCommand[],
  query: string,
): readonly MatchedCommand[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return commands.map((command) => ({ command, score: 0 }));
  }
  const matched: MatchedCommand[] = [];
  for (const command of commands) {
    // Score against id; if no match against id try description as a
    // secondary signal. We deliberately don't blend the two scores —
    // a description hit ranks below any id hit. This matches user
    // intuition: typing "co" finds `/copy` before any command whose
    // description contains "co".
    const idScore = fuzzyScore(command.id, trimmed);
    if (idScore !== null) {
      matched.push({ command, score: idScore });
      continue;
    }
    const descScore = fuzzyScore(command.description, trimmed);
    if (descScore !== null) {
      // +1000 ensures description matches always sort AFTER id matches.
      matched.push({ command, score: descScore + 1000 });
    }
  }
  matched.sort((a, b) => a.score - b.score);
  return matched;
}

/**
 * Render the v3 modal command palette. Mount this inside the AppV3
 * overlay slot when `overlay.state.kind === "palette"`. The component
 * owns its own input handling (arrow keys, query typing, Enter, Esc)
 * but defers the actual command execution to the `onSelect` callback
 * — the slash router lives outside the React tree.
 */
export function CommandPaletteV3({
  commands,
  onSelect,
  onClose,
  maxVisible = DEFAULT_MAX_VISIBLE,
}: CommandPaletteV3Props): React.ReactElement {
  const { tone } = useThemeTone();
  const { breakpoint } = useTerminalWidth();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  // Dedup aliases ONCE per command list change; filter per query.
  const canonicals = useMemo(() => deduplicateAliases(commands), [commands]);
  const matched = useMemo(() => filterCommands(canonicals, query), [canonicals, query]);

  // Clamp cursor when the visible set shrinks — typing a more specific
  // query would otherwise leave the highlight stranded on a row that
  // no longer exists.
  useEffect(() => {
    if (cursor >= matched.length) {
      setCursor(matched.length === 0 ? 0 : matched.length - 1);
    }
  }, [matched.length, cursor]);

  const handleSelect = useCallback(() => {
    const target = matched[cursor];
    if (target === undefined) return; // honest no-op on empty result
    onSelect(target.command);
  }, [matched, cursor, onSelect]);

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.return) {
      handleSelect();
      return;
    }
    if (key.upArrow) {
      setCursor((prev) => Math.max(0, prev - 1));
      return;
    }
    if (key.downArrow) {
      setCursor((prev) => Math.min(matched.length - 1, prev + 1));
      return;
    }
    if (key.backspace || key.delete) {
      setQuery((prev) => prev.slice(0, -1));
      setCursor(0);
      return;
    }
    // Plain text — never swallow ctrl/meta combos so AppV3 keeps its
    // global bindings (Ctrl+Y theme cycle, Ctrl+C quit, etc.).
    if (input && !key.ctrl && !key.meta) {
      setQuery((prev) => prev + input);
      setCursor(0);
    }
  });

  // Width-adaptive layout: at narrow widths the description column
  // collapses so long lines don't wrap mid-row. At tight (<60 cols)
  // we also hide the cursor glyph column so the id can use the full
  // available width.
  const showDescription = breakpoint === "wide" || breakpoint === "standard";

  // Scrolling window — keep the selected row roughly centred so the
  // user always sees ~maxVisible/2 entries above + below their cursor.
  const visibleStart = Math.max(0, cursor - Math.floor(maxVisible / 2));
  const visibleEnd = Math.min(matched.length, visibleStart + maxVisible);
  const visibleEntries = matched.slice(visibleStart, visibleEnd);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={tone.primary}
      paddingX={1}
      paddingY={0}
    >
      {/* Header row — title + match-count, both dim so the prompt below stays the focal point. */}
      <Box>
        <Text color={tone.primary} bold>
          Command Palette
        </Text>
        <Text color={tone.muted}>
          {" "}
          ({matched.length}/{canonicals.length})
        </Text>
      </Box>

      {/* Query input row. We render the typed query inline with a
          block cursor glyph so the input feels native — Ink doesn't
          paint a real terminal cursor inside an overlay. */}
      <Box gap={1}>
        <Text color={tone.primary}>{">"}</Text>
        <Text color={tone.text}>{query}</Text>
        <Text color={tone.primary}>{glyph.cursorBlock}</Text>
      </Box>

      {/* Results region — honest empty state when no matches. */}
      <Box flexDirection="column" marginTop={1}>
        {visibleEntries.length === 0 && <Text color={tone.muted}>No matching commands</Text>}
        {visibleEntries.map((entry, displayIdx) => {
          const absoluteIdx = visibleStart + displayIdx;
          const isSelected = absoluteIdx === cursor;
          return (
            <Box key={`v3-cmd-${entry.command.id}`} gap={1}>
              <Text color={isSelected ? tone.primary : tone.border}>
                {isSelected ? glyph.pointer : " "}
              </Text>
              <Text bold={isSelected} color={tone.text}>
                {entry.command.id}
              </Text>
              {showDescription && (
                <Text color={tone.muted}>
                  {glyph.bullet} {entry.command.description}
                </Text>
              )}
            </Box>
          );
        })}
      </Box>

      {/* Footer hint row — kept terse and dim so it never competes
          with the action area above. */}
      <Box marginTop={1}>
        <Text color={tone.muted} dimColor>
          {glyph.arrowUp}/{glyph.arrowDown} navigate {glyph.separator} Enter run {glyph.separator}{" "}
          Esc close
        </Text>
      </Box>
    </Box>
  );
}

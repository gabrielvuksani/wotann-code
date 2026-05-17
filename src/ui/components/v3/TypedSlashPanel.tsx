/**
 * TypedSlashPanel — inline `/`-prefix autocomplete that mounts ABOVE
 * the composer when the user is typing a slash command.
 *
 * Distinct from `CommandPaletteV3`:
 *   - CommandPaletteV3 is a MODAL palette opened by Ctrl+K / Ctrl+P.
 *     It steals focus, centres on the screen, and is dismissed with Esc.
 *   - TypedSlashPanel is an INLINE auto-suggest that follows the
 *     composer's draft value. It never steals focus — the composer
 *     keeps owning keystrokes. The panel just shows what `/` prefix the
 *     user has typed could resolve to.
 *
 * Two roles in the v3 chrome:
 *   1. Surfaces the live filter of registered slash commands as the
 *      user types — Codex/Crush/OpenCode parity ergonomic.
 *   2. Renders a tiny "Enter to run" hint when the typed text is
 *      EXACTLY a registered command (or alias) so the user has a
 *      visual cue that submission will dispatch rather than echo.
 *
 * The panel is purely visual — no keyboard handlers, no state mutation.
 * Selection happens when the user hits Enter in the composer; the
 * composer's submit handler reads the same `draft` string and routes
 * through the slash router. This keeps PromptInput unchanged.
 *
 * ── Quality bars ─────────────────────────────────────────────────────
 *  - QB#1 immutability: input `commands` is never mutated; filtered
 *    list is materialised fresh per render via `useMemo`.
 *  - QB#6 honest fallback: when the draft starts with `/` but matches
 *    nothing, we render an explicit `No matching commands` line —
 *    never silently nothing.
 *  - QB#19 zombie-free: AppV3 mounts this component when the draft
 *    starts with `/`; the export is consumed by AppV3.
 */

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import { glyph } from "../../theme/tokens.js";
import type { SlashCommand } from "../../slash-commands/index.js";

export interface TypedSlashPanelProps {
  /** Live composer draft value — the panel filters when this starts with `/`. */
  readonly draft: string;
  /** Slash-router commands to filter. Typically `slashRouter.list()`. */
  readonly commands: readonly SlashCommand[];
  /** Max rows to render. Defaults to 6 — same as v2 ergonomic. */
  readonly maxVisible?: number;
}

const DEFAULT_MAX_VISIBLE = 6;

/**
 * Filter slash commands by prefix + substring of the typed draft. The
 * ranking matches PromptInput's built-in slash panel so the two render
 * surfaces stay consistent for the user.
 *
 *   exact     — command equals the typed query (Enter will dispatch)
 *   prefix    — command starts with the typed query
 *   substring — command contains the suffix after the slash
 */
function rankCommands(
  commands: readonly SlashCommand[],
  draft: string,
  cap: number,
): readonly SlashCommand[] {
  const query = draft.toLowerCase();
  // `/` alone: surface the full list (capped).
  if (query === "/") {
    return commands.slice(0, cap);
  }
  const exact: SlashCommand[] = [];
  const prefix: SlashCommand[] = [];
  const substring: SlashCommand[] = [];
  const sub = query.slice(1);
  for (const cmd of commands) {
    if (cmd.id === query) exact.push(cmd);
    else if (cmd.id.startsWith(query)) prefix.push(cmd);
    else if (cmd.id.toLowerCase().includes(sub)) substring.push(cmd);
  }
  return [...exact, ...prefix, ...substring].slice(0, cap);
}

/**
 * Returns true when the draft EXACTLY matches a registered command id
 * or any of its aliases. The composer uses this to colour the panel
 * border (matched = success-coloured) so the user sees that Enter will
 * dispatch the command rather than be echoed as a user message.
 */
function isExactMatch(commands: readonly SlashCommand[], draft: string): boolean {
  const id = draft.split(/\s+/)[0]; // drop trailing arg
  if (id === undefined || id.length === 0) return false;
  for (const cmd of commands) {
    if (cmd.id === id) return true;
    if (cmd.aliases?.includes(id) === true) return true;
  }
  return false;
}

export function TypedSlashPanel({
  draft,
  commands,
  maxVisible = DEFAULT_MAX_VISIBLE,
}: TypedSlashPanelProps): React.ReactElement | null {
  const { tone } = useThemeTone();
  // The panel ONLY renders when the draft starts with `/`. AppV3 also
  // gates the mount on this condition; the internal guard is defence
  // in depth so the panel can be exported standalone for tests.
  const shouldShow = draft.startsWith("/");
  const matched = useMemo(
    () => (shouldShow ? rankCommands(commands, draft, maxVisible) : []),
    [shouldShow, commands, draft, maxVisible],
  );
  const exactly = useMemo(
    () => (shouldShow ? isExactMatch(commands, draft) : false),
    [shouldShow, commands, draft],
  );
  if (!shouldShow) return null;

  // Border colour signals match state: exact match (Enter dispatches)
  // uses success; partial match uses primary; empty result uses error.
  const borderColor = exactly ? tone.success : matched.length > 0 ? tone.primary : tone.error;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={borderColor} paddingX={1}>
      {matched.length === 0 ? (
        <Text color={tone.muted}>No matching commands. Press Esc to clear or keep typing.</Text>
      ) : (
        <>
          {matched.map((cmd) => (
            <Box key={`typed-slash-${cmd.id}`} gap={1}>
              <Text color={tone.primary} bold>
                {cmd.id}
              </Text>
              <Text color={tone.muted}>{glyph.bullet}</Text>
              <Text color={tone.muted}>{cmd.description}</Text>
            </Box>
          ))}
        </>
      )}
      <Box gap={1} marginTop={0}>
        <Text color={tone.muted} dimColor>
          {exactly ? "Enter dispatches" : "Tab autocompletes"} {glyph.separator} {glyph.arrowUp}/
          {glyph.arrowDown} navigate in popup {glyph.separator} Esc cancels
        </Text>
      </Box>
    </Box>
  );
}

/**
 * Pure helper exposed for tests + the AppV3 submit wire so both surfaces
 * use the SAME exact-match algorithm. Keeps the dispatch decision and
 * the visual border-colour decision in sync.
 */
export function draftIsExactSlashMatch(commands: readonly SlashCommand[], draft: string): boolean {
  return isExactMatch(commands, draft);
}

/**
 * TranscriptRow — one message in the v2 borderless transcript.
 *
 * Header: `<role-glyph> <role>                      <arrow> HH:MM`
 *   - User rows use `rune.ask` (ᚠ) + `glyph.arrowUserBack` (↶).
 *   - Assistant rows use `rune.relay` (ᚱ) + `glyph.arrowAssistantForward` (↳).
 *   - System rows use `glyph.bullet` (·) + no arrow.
 *   - Tool rows are rendered via `ToolCallRow`, NOT this component;
 *     we still handle the `tool` role here for forwards-compat so
 *     consumers can drop bare-text tool messages in without erroring.
 *
 * Body: free-form text rendered with a left indent of two spaces so the
 * role badge above visually anchors the content underneath. No card,
 * no border — the transcript flows.
 *
 * No emoji. Runes and box-drawing glyphs only (hard rule §4.5).
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph, rune } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

export type TranscriptRole = "user" | "assistant" | "system" | "tool";

export interface TranscriptRowProps {
  readonly role: TranscriptRole;
  readonly content: string;
  /**
   * Optional message timestamp (ms epoch). When unset the right-aligned
   * timestamp pillar is omitted entirely — keeps test snapshots stable
   * since otherwise the clock-time would tick on every render.
   */
  readonly timestamp?: number;
  /**
   * Force a specific time string for testing — overrides timestamp.
   * Production callers pass `timestamp` and let the row format it.
   */
  readonly formattedTime?: string;
}

interface RoleStyle {
  readonly badge: string;
  readonly label: string;
  readonly arrow: string | null;
  /** Tone slot — picks from `tone[…]` keys. */
  readonly tone: "primary" | "rune" | "muted" | "success" | "warning" | "info" | "text";
}

const ROLE_STYLES: Readonly<Record<TranscriptRole, RoleStyle>> = {
  user: { badge: rune.ask, label: "user", arrow: glyph.arrowUserBack, tone: "rune" },
  assistant: {
    badge: rune.relay,
    label: "wotann",
    arrow: glyph.arrowAssistantForward,
    tone: "rune",
  },
  system: { badge: glyph.bullet, label: "system", arrow: null, tone: "warning" },
  // Tool rows usually go through ToolCallRow; if a caller passes a
  // bare text tool message we fall back to a neutral muted styling.
  tool: { badge: glyph.bullet, label: "tool", arrow: null, tone: "muted" },
};

function formatTime(timestamp: number | undefined): string | null {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function TranscriptRow({
  role,
  content,
  timestamp,
  formattedTime,
}: TranscriptRowProps): React.ReactElement {
  const { tone } = useThemeTone();
  const style = ROLE_STYLES[role];
  const badgeColor = tone[style.tone];
  const timeString = formattedTime ?? formatTime(timestamp);
  // Split content on \n so we render each line as its own `<Text>` —
  // Ink wraps single-line `<Text>` poorly when intermixed with Box
  // siblings; explicit per-line nodes give predictable layout.
  const lines = content.length === 0 ? [""] : content.split("\n");

  return (
    <Box flexDirection="column" marginBottom={1}>
      {/* Header — role badge + label on the left, timestamp pillar on the right. */}
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text color={badgeColor} bold>
            {style.badge}
          </Text>
          <Text color={badgeColor} bold>
            {style.label}
          </Text>
        </Box>
        {timeString !== null && (
          <Box gap={1}>
            {style.arrow !== null && <Text color={tone.muted}>{style.arrow}</Text>}
            <Text color={tone.muted}>{timeString}</Text>
          </Box>
        )}
      </Box>
      {/* Body — indented 2 cols under the badge so the role anchor stays
          visually attached to the prose. */}
      <Box flexDirection="column" paddingLeft={2}>
        {lines.map((line, i) => (
          <Text key={`row-${role}-line-${i}`} color={tone.text}>
            {line.length === 0 ? " " : line}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

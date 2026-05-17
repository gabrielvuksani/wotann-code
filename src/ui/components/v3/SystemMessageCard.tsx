/**
 * SystemMessageCard — distinct inline render for slash-command results
 * and other system-level transcript entries.
 *
 * The v3 Transcript currently renders system messages with the same
 * `▎` gutter as user/assistant rows, just with the `system` label and
 * the warning tone. That's fine for a 1-line confirmation but it
 * doesn't visually separate the "I typed /model and the harness
 * responded" turn from a regular user prompt — they look like peers in
 * a chat thread.
 *
 * This component is a richer render path for slash dispatch results:
 *   - left gutter glyph uses `⟫` (or `>>` on Tier C) to signal "harness
 *     output, not assistant output"
 *   - title in the success tone with the originating command id
 *   - body in muted text so it reads as informational
 *   - optional `error` body in error tone for failed dispatches
 *
 * The card is rendered as a single Transcript row (role=`system`) — we
 * do NOT change the Transcript schema. Instead, AppV3 wraps the
 * system message content with a marker and the Transcript notices
 * the marker and routes to this component. The marker format lives at
 * the top of this file as a stable token so tests can match it.
 *
 * ── Quality bars ─────────────────────────────────────────────────────
 *  - QB#1 immutability: pure FC, no state, no input mutation.
 *  - QB#6 honest fallback: `error` and `body` are rendered separately
 *    so a failed dispatch ALWAYS renders the reason — never silently
 *    nothing.
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";

/**
 * Stable serialization token. AppV3 builds the system message content
 * with `formatSlashResultMessage()` (below); the Transcript splits on
 * this token to recover the structured fields.
 *
 * The marker uses a glyph that's vanishingly unlikely to appear in
 * organic slash-command output: `` (Start of Heading, an ASCII
 * control byte). Any caller writing literal SOH bytes into their
 * output is doing something exotic enough to warrant breaking parity
 * with this card layout.
 */
export const SLASH_RESULT_MARKER = "wotann:slash-result";

export interface SlashResultPayload {
  /** Command id that produced this result, including the leading `/`. */
  readonly command: string;
  /** `true` when the dispatch succeeded; `false` for honest failures. */
  readonly ok: boolean;
  /** Primary message (success case) — multi-line allowed. */
  readonly body?: string;
  /** Failure reason (when ok=false). Either body or reason must be present. */
  readonly reason?: string;
}

/**
 * Serialise a slash result into the wire format the Transcript will
 * route to SystemMessageCard. Format:
 *
 *   <MARKER><JSON><MARKER>
 *
 * The JSON includes a schema version so a future format change can be
 * back-compatible.
 */
export function formatSlashResultMessage(payload: SlashResultPayload): string {
  return `${SLASH_RESULT_MARKER}${JSON.stringify({ v: 1, ...payload })}${SLASH_RESULT_MARKER}`;
}

/**
 * Parse a system-message content string back into a SlashResultPayload.
 * Returns null when the content isn't marker-wrapped, so the Transcript
 * can keep its default rendering path for non-slash system messages.
 */
export function parseSlashResultMessage(content: string): SlashResultPayload | null {
  if (!content.startsWith(SLASH_RESULT_MARKER)) return null;
  if (!content.endsWith(SLASH_RESULT_MARKER)) return null;
  const inner = content.slice(SLASH_RESULT_MARKER.length, -SLASH_RESULT_MARKER.length);
  try {
    const parsed = JSON.parse(inner) as Partial<SlashResultPayload> & { v?: number };
    if (parsed === null || typeof parsed !== "object") return null;
    if (typeof parsed.command !== "string" || typeof parsed.ok !== "boolean") {
      return null;
    }
    return {
      command: parsed.command,
      ok: parsed.ok,
      body: typeof parsed.body === "string" ? parsed.body : undefined,
      reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
    };
  } catch {
    // Malformed JSON inside the marker — fall back to default rendering.
    return null;
  }
}

export interface SystemMessageCardProps {
  readonly payload: SlashResultPayload;
  readonly profile: CapabilityProfile;
}

export function SystemMessageCard({
  payload,
  profile,
}: SystemMessageCardProps): React.ReactElement {
  const { tone } = useThemeTone();
  const gutterGlyph = profile.tier === "C" ? "::" : "⟫";
  const accent = payload.ok ? tone.success : tone.error;
  const bodyLines = (payload.body ?? "").split("\n");
  const reasonLines = (payload.reason ?? "").split("\n");
  return (
    <Box flexDirection="row" marginBottom={1}>
      <Box flexDirection="column" marginRight={1}>
        <Text color={accent} bold>
          {gutterGlyph}
        </Text>
      </Box>
      <Box flexDirection="column" flexGrow={1}>
        <Box gap={1}>
          <Text color={accent} bold>
            {payload.ok ? "system" : "system-error"}
          </Text>
          <Text color={tone.muted}>{payload.command}</Text>
        </Box>
        {payload.ok &&
          payload.body !== undefined &&
          bodyLines.map((line, i) => (
            <Text key={`slash-body-${i}`} color={tone.text}>
              {line.length === 0 ? " " : line}
            </Text>
          ))}
        {!payload.ok &&
          reasonLines.map((line, i) => (
            <Text key={`slash-reason-${i}`} color={tone.error}>
              {line.length === 0 ? " " : line}
            </Text>
          ))}
      </Box>
    </Box>
  );
}

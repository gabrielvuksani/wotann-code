/**
 * Transcript — v3 borderless message log with tier-aware ornaments.
 *
 * Renders the conversation flat (no outer card). Each row gets a left
 * `▎` gutter glyph (Tier A/B) or `|` (Tier C) so the eye can scan
 * role boundaries without a heavy box per message.
 *
 * Width-aware: at `tight` and `narrow` breakpoints, the per-row left
 * padding collapses to 0 so the available column count goes to text
 * content rather than chrome. At `standard`/`wide` we add 1-2 cols of
 * indent for visual breathing room.
 *
 * Inline image support: image attachments with a data URI are mounted
 * through KittyGraphics, which chooses kitty / iTerm2 / sixel / unicode
 * fallback from the terminal capability probe.
 */

import React from "react";
import { Box, Static, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { spacingForWidth } from "../../theme/tokens-v3.js";
import type { TerminalCapabilities } from "../../terminal-capabilities.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import { TranscriptRow } from "./TranscriptRow.js";

export type TranscriptRole = "user" | "assistant" | "system" | "tool";

export interface TranscriptAttachmentV3 {
  readonly kind: "image" | "file";
  readonly path: string;
  /** Optional inline-image data URI — only rendered on Tier A. */
  readonly dataUri?: string;
}

export interface TranscriptMessageV3 {
  readonly id: string;
  readonly role: TranscriptRole;
  readonly content: string;
  readonly timestamp?: number;
  readonly attachments?: readonly TranscriptAttachmentV3[];
}

export interface TranscriptProps {
  readonly messages: readonly TranscriptMessageV3[];
  readonly profile: CapabilityProfile;
  /**
   * Maximum number of message rows to render in the live viewport.
   * Undefined keeps the legacy full transcript for standalone renders.
   */
  readonly visibleCount?: number;
  /**
   * Message-count offset from the bottom of the transcript. `0` means
   * newest messages; higher values page back into older turns.
   */
  readonly scrollOffset?: number;
  readonly terminalCapabilities: TerminalCapabilities;
  /**
   * AppV4 inline mode: render committed history via Ink `<Static>`
   * (write-once into native terminal scrollback) and only the in-flight
   * turn live. Off (default) keeps the legacy windowed alt-buffer render.
   */
  readonly inline?: boolean;
  /**
   * Count of finalized (committed) messages. In inline mode,
   * `messages[0..committedCount)` render in `<Static>` and
   * `messages[committedCount..)` render live. Defaults to `messages.length`
   * (everything committed — the idle state) when omitted.
   */
  readonly committedCount?: number;
  /**
   * Monotonic epoch that remounts the `<Static>` region. Bumped on
   * `/clear` so Static's internal append-index resets to 0 — required
   * because Static only ever appends and would otherwise silently drop
   * every row added after a clear.
   */
  readonly staticEpoch?: number;
}

export interface TranscriptWindow {
  readonly messages: readonly TranscriptMessageV3[];
  readonly hiddenBefore: number;
  readonly hiddenAfter: number;
  readonly scrollOffset: number;
}

export function selectTranscriptWindow(
  messages: readonly TranscriptMessageV3[],
  visibleCount: number | undefined,
  scrollOffset = 0,
): TranscriptWindow {
  const capacity =
    typeof visibleCount === "number" && Number.isFinite(visibleCount)
      ? Math.max(1, Math.floor(visibleCount))
      : messages.length;
  if (messages.length <= capacity) {
    return {
      messages,
      hiddenBefore: 0,
      hiddenAfter: 0,
      scrollOffset: 0,
    };
  }

  const maxOffset = Math.max(0, messages.length - capacity);
  const clampedOffset = Math.min(Math.max(0, Math.floor(scrollOffset)), maxOffset);
  const end = messages.length - clampedOffset;
  const start = Math.max(0, end - capacity);
  return {
    messages: messages.slice(start, end),
    hiddenBefore: start,
    hiddenAfter: messages.length - end,
    scrollOffset: clampedOffset,
  };
}

export function Transcript({
  messages,
  profile,
  visibleCount,
  scrollOffset = 0,
  terminalCapabilities,
  inline = false,
  committedCount,
  staticEpoch = 0,
}: TranscriptProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { breakpoint } = useTerminalWidth();
  const spacing = spacingForWidth(breakpoint);

  // AppV4 inline render: committed history → Ink <Static> (written once
  // into the terminal's native scrollback), and ONLY the in-flight turn
  // repaints. This is the streaming-flicker fix. It requires the main
  // buffer (the alt buffer has no scrollback); the mount path guarantees
  // alt-buffer is skipped whenever inline is on. The windowed
  // selectTranscriptWindow paging below is replaced by native scrollback.
  if (inline) {
    const boundary = Math.max(0, Math.min(committedCount ?? messages.length, messages.length));
    const committed = messages.slice(0, boundary);
    const live = messages.slice(boundary);
    const pad = spacing.transcriptRowPaddingX;
    return (
      <Box flexDirection="column">
        <Static key={staticEpoch} items={committed}>
          {(msg) => (
            <Box key={msg.id} paddingX={pad}>
              <TranscriptRow
                msg={msg}
                profile={profile}
                terminalCapabilities={terminalCapabilities}
              />
            </Box>
          )}
        </Static>
        {live.length > 0 && (
          <Box flexDirection="column" paddingX={pad}>
            {live.map((msg) => (
              <TranscriptRow
                key={msg.id}
                msg={msg}
                profile={profile}
                terminalCapabilities={terminalCapabilities}
              />
            ))}
          </Box>
        )}
      </Box>
    );
  }

  const window = selectTranscriptWindow(messages, visibleCount, scrollOffset);
  return (
    <Box flexDirection="column" paddingX={spacing.transcriptRowPaddingX}>
      {window.hiddenBefore > 0 && <Text color={tone.muted}>↑ {window.hiddenBefore} earlier</Text>}
      {window.messages.map((msg) => (
        <TranscriptRow
          key={msg.id}
          msg={msg}
          profile={profile}
          terminalCapabilities={terminalCapabilities}
        />
      ))}
      {window.hiddenAfter > 0 && <Text color={tone.muted}>↓ {window.hiddenAfter} newer</Text>}
    </Box>
  );
}

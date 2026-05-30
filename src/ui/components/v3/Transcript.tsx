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
import { Box, Text } from "ink";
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
}: TranscriptProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { breakpoint } = useTerminalWidth();
  const spacing = spacingForWidth(breakpoint);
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

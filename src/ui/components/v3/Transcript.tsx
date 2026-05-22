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
import { glyph } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { spacingForWidth } from "../../theme/tokens-v3.js";
import type { TerminalCapabilities } from "../../terminal-capabilities.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import { parseSlashResultMessage, SystemMessageCard } from "./SystemMessageCard.js";
import { KittyGraphics } from "./KittyGraphics.js";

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

interface RoleStyle {
  /** Glyph rendered in the left gutter. */
  readonly gutterTone: "primary" | "rune" | "muted" | "warning";
  /** Glyph rendered as the role badge. */
  readonly badge: string;
  /** Spelled-out role label. */
  readonly label: string;
}

// Minimal role markers — Claude Code / Codex parity. User gets a
// single subtle ❯ (same glyph as the composer prompt); the assistant
// is PURE content (no badge, no label, no gutter) — the biggest
// declutter; system/tool get a dim · marker. No per-message gutter
// bar, no Norse runes, nothing bold.
const ROLE_STYLES_AB: Readonly<Record<TranscriptRole, RoleStyle>> = {
  user: { gutterTone: "primary", badge: glyph.prompt, label: "" },
  assistant: { gutterTone: "muted", badge: "", label: "" },
  system: { gutterTone: "warning", badge: "·", label: "system" },
  tool: { gutterTone: "muted", badge: "·", label: "tool" },
};

const ROLE_STYLES_C: Readonly<Record<TranscriptRole, RoleStyle>> = {
  user: { gutterTone: "primary", badge: ">", label: "" },
  assistant: { gutterTone: "muted", badge: "", label: "" },
  system: { gutterTone: "warning", badge: "*", label: "system" },
  tool: { gutterTone: "muted", badge: "*", label: "tool" },
};

function formatTime(timestamp: number | undefined): string | null {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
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
  const styles = profile.tier === "C" ? ROLE_STYLES_C : ROLE_STYLES_AB;
  const window = selectTranscriptWindow(messages, visibleCount, scrollOffset);

  return (
    <Box flexDirection="column" paddingX={spacing.transcriptRowPaddingX}>
      {window.hiddenBefore > 0 && <Text color={tone.muted}>↑ {window.hiddenBefore} earlier</Text>}
      {window.messages.map((msg) => {
        // Route slash-command results to the richer SystemMessageCard so
        // a `/model` dispatch reads as a harness response rather than a
        // user message. The marker-based handshake keeps the Transcript
        // schema unchanged — system messages without the marker fall
        // through to the default render below.
        if (msg.role === "system") {
          const payload = parseSlashResultMessage(msg.content);
          if (payload !== null) {
            return <SystemMessageCard key={msg.id} payload={payload} profile={profile} />;
          }
        }
        const style = styles[msg.role];
        const gutterColor = tone[style.gutterTone];
        const timeString = formatTime(msg.timestamp);
        const lines = msg.content.length === 0 ? [""] : msg.content.split("\n");
        const attachments = msg.attachments ?? [];

        const hasHeader = style.badge !== "" || style.label !== "" || timeString !== null;
        return (
          <Box key={msg.id} flexDirection="column" marginBottom={1}>
            {/* Minimal header — only when there's a marker/label/time.
                Assistant rows render as PURE content (no header row),
                Claude-Code-style. No gutter bar, no bold. */}
            {hasHeader && (
              <Box justifyContent="space-between">
                <Box gap={1}>
                  {style.badge !== "" && <Text color={gutterColor}>{style.badge}</Text>}
                  {style.label !== "" && <Text color={gutterColor}>{style.label}</Text>}
                </Box>
                {timeString !== null && <Text color={tone.muted}>{timeString}</Text>}
              </Box>
            )}
            {lines.map((line, i) => (
              <Text key={`msg-${msg.id}-line-${i}`} color={tone.text}>
                {line.length === 0 ? " " : line}
              </Text>
            ))}
            {attachments.map((attachment, i) => {
              if (attachment.kind === "image" && attachment.dataUri !== undefined) {
                return (
                  <KittyGraphics
                    key={`msg-${msg.id}-att-${i}`}
                    source={attachment.dataUri}
                    capabilities={terminalCapabilities}
                    rows={profile.tier === "C" ? 3 : 5}
                    columns={profile.tier === "C" ? 28 : 40}
                    caption={attachment.path}
                  />
                );
              }
              const label = attachment.kind === "image" ? "image" : "file";
              return (
                <Text key={`msg-${msg.id}-att-${i}`} color={tone.muted} italic>
                  [{label}: {attachment.path}]
                </Text>
              );
            })}
          </Box>
        );
      })}
      {window.hiddenAfter > 0 && <Text color={tone.muted}>↓ {window.hiddenAfter} newer</Text>}
    </Box>
  );
}

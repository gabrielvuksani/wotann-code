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
 * Stub for inline image support (Tier A only): the `attachment` field
 * on `TranscriptMessageV3` is wired through but the actual kitty
 * graphics renderer lives in a separate module (`canvas.ts`). For
 * Tier B/C the attachment falls back to a `[image: path]` placeholder.
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { spacingForWidth } from "../../theme/tokens-v3.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import { parseSlashResultMessage, SystemMessageCard } from "./SystemMessageCard.js";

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

function renderAttachment(attachment: TranscriptAttachmentV3, profile: CapabilityProfile): string {
  // Tier A with kitty graphics could render dataUri inline — that
  // path lives in `canvas.ts` and isn't part of the v3 shell scope.
  // We always render a placeholder string so the transcript stays
  // text-correct; the future graphics renderer will overlay on top.
  if (profile.tier === "A" && profile.kittyGraphics && attachment.dataUri !== undefined) {
    return `[image inline: ${attachment.path}]`;
  }
  return attachment.kind === "image" ? `[image: ${attachment.path}]` : `[file: ${attachment.path}]`;
}

export function Transcript({ messages, profile }: TranscriptProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { breakpoint } = useTerminalWidth();
  const spacing = spacingForWidth(breakpoint);
  const styles = profile.tier === "C" ? ROLE_STYLES_C : ROLE_STYLES_AB;

  return (
    <Box flexDirection="column" paddingX={spacing.transcriptRowPaddingX}>
      {messages.map((msg) => {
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
        const attachmentLines = (msg.attachments ?? []).map((a) => renderAttachment(a, profile));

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
            {attachmentLines.map((line, i) => (
              <Text key={`msg-${msg.id}-att-${i}`} color={tone.muted} italic>
                {line}
              </Text>
            ))}
          </Box>
        );
      })}
    </Box>
  );
}

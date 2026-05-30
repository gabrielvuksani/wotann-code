/**
 * TranscriptRow — a single memoized conversation row.
 *
 * Extracted from `Transcript.tsx`'s inline row map so it can be rendered
 * in BOTH places the AppV4 inline model needs it:
 *   1. Committed history inside Ink `<Static>` (write-once → terminal
 *      scrollback). Static never re-renders an emitted row, so the memo
 *      is moot there — but identity-stable rows keep the contract clean.
 *   2. The live in-flight turn (the streaming assistant row + its tool
 *      rows). Here the memo earns its keep: while the assistant row's
 *      content grows token-by-token, the sibling rows (the user prompt,
 *      finished tool rows) MUST NOT re-render.
 *
 * Why a CUSTOM comparator (not the default shallow `React.memo`):
 * `toTranscriptMessages` rebuilds a fresh object for every message on
 * every render (`messages.map((m) => ({...}))`), so a by-reference memo
 * would re-render every row on every streamed token — defeating the
 * point. We compare the fields that actually drive the render. The
 * `attachments` array survives a reference check because
 * `toTranscriptMessages` threads the SAME array through (it never copies
 * it), so an unchanged message keeps an identity-stable attachments ref.
 *
 * Rendering is byte-identical to the prior inline map (Phase 1 is a pure
 * no-op refactor): the horizontal padding stays a concern of the
 * container/Static call-site, never the row, so this component composes
 * the same in either mounting context.
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import type { TerminalCapabilities } from "../../terminal-capabilities.js";
import { parseSlashResultMessage, SystemMessageCard } from "./SystemMessageCard.js";
import { KittyGraphics } from "./KittyGraphics.js";
import type { TranscriptMessageV3, TranscriptRole } from "./Transcript.js";

interface RoleStyle {
  /** Tone applied to the gutter glyph + label. */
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

export interface TranscriptRowProps {
  readonly msg: TranscriptMessageV3;
  readonly profile: CapabilityProfile;
  readonly terminalCapabilities: TerminalCapabilities;
}

function TranscriptRowImpl({
  msg,
  profile,
  terminalCapabilities,
}: TranscriptRowProps): React.ReactElement {
  const { tone } = useThemeTone();
  const styles = profile.tier === "C" ? ROLE_STYLES_C : ROLE_STYLES_AB;

  // Route slash-command results to the richer SystemMessageCard so a
  // `/model` dispatch reads as a harness response rather than a user
  // message. The marker-based handshake keeps the Transcript schema
  // unchanged — system messages without the marker fall through to the
  // default render below.
  if (msg.role === "system") {
    const payload = parseSlashResultMessage(msg.content);
    if (payload !== null) {
      return <SystemMessageCard payload={payload} profile={profile} />;
    }
  }

  const style = styles[msg.role];
  const gutterColor = tone[style.gutterTone];
  const timeString = formatTime(msg.timestamp);
  const lines = msg.content.length === 0 ? [""] : msg.content.split("\n");
  const attachments = msg.attachments ?? [];
  const hasHeader = style.badge !== "" || style.label !== "" || timeString !== null;

  return (
    <Box flexDirection="column" marginBottom={1}>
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
}

/**
 * Memo comparator — return TRUE to SKIP a re-render. Exported for direct
 * unit testing (the streaming hot-path depends on this returning true for
 * an unchanged sibling row while the assistant row streams).
 */
export function transcriptRowsEqual(prev: TranscriptRowProps, next: TranscriptRowProps): boolean {
  return (
    prev.msg.id === next.msg.id &&
    prev.msg.content === next.msg.content &&
    prev.msg.role === next.msg.role &&
    prev.msg.timestamp === next.msg.timestamp &&
    prev.msg.attachments === next.msg.attachments &&
    prev.profile === next.profile &&
    prev.terminalCapabilities === next.terminalCapabilities
  );
}

export const TranscriptRow = React.memo(TranscriptRowImpl, transcriptRowsEqual);

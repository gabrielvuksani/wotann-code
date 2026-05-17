/**
 * SidePane — ephemeral fork pane (Codex pattern).
 *
 * The Codex CLI ships an "ephemeral right pane" that lets users spin
 * up a side conversation without polluting the main transcript. The
 * user toggles it with Cmd+Shift+S (Mac) / Ctrl+Shift+S (Linux/Win),
 * a vertical pane slides in on the right of the screen, and they can
 * chat with the agent in isolation. Dismissing the pane discards the
 * side transcript — explicit pin/promote moves it into the main one.
 *
 * Design contract:
 *   - Renders a TRANSCRIPT SNAPSHOT (read-only copy of the main
 *     transcript at the moment of toggle) plus a CHILD COMPOSER
 *     scoped to the pane.
 *   - Toggled via `wotann:side-toggle` runtime event. AppV3 owns the
 *     keystroke binding (Cmd+Shift+S) — this component just reads the
 *     `visible` prop. Tests drive `visible` directly to verify both
 *     branches without keystrokes.
 *   - When not visible, renders `null` so the host layout doesn't
 *     reserve a column.
 *   - Width behaviour: the pane width is clamped between 40 and
 *     `Math.floor(columns/2)` so it never crowds the main column out
 *     on narrow terminals. Below 80 cols the pane mounts as
 *     FULL-WIDTH overlay (a "side pane" doesn't make sense at that
 *     width — we approximate with a vertical overlay).
 *
 * Quality bars:
 *   QB#1 immutability: takes a `messages` snapshot at mount via prop;
 *        never mutates the host transcript.
 *   QB#6 honest fallback: when `messages` is empty, the pane shows
 *        "(empty fork)" so the user knows the snapshot took.
 *   QB#19 zombie-free: every code path here is exercised by
 *        `tests/ui/components/v3/SidePane.test.tsx`.
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { glyphsForTier } from "../../theme/tokens-v3.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import type { TranscriptMessageV3 } from "./Transcript.js";

// ── Public types ─────────────────────────────────────────────────────

export interface SidePaneProps {
  /** Whether the pane is currently mounted. AppV3 flips this via Cmd+Shift+S. */
  readonly visible: boolean;
  /**
   * Snapshot of the main transcript at the moment the pane was
   * toggled. The pane renders these read-only — typing in the
   * composer below appends to a SEPARATE local transcript handed
   * back via `onSendMessage`.
   */
  readonly snapshotMessages: readonly TranscriptMessageV3[];
  /**
   * Per-pane local transcript. Empty on first mount; AppV3 appends
   * here as the user chats inside the pane.
   */
  readonly localMessages: readonly TranscriptMessageV3[];
  /** Profile drives glyphs + border style. */
  readonly profile: CapabilityProfile;
  /**
   * Title shown at the top of the pane. Defaults to "Side Fork".
   */
  readonly title?: string;
  /** Children — typically the in-pane composer / prompt input. */
  readonly children?: React.ReactNode;
  /** Optional pinned width override for tests. */
  readonly columnsOverride?: number;
  /**
   * Optional pin handler — called when the user runs the in-pane
   * `/pin` slash to promote the local messages into the host
   * transcript. The pane itself doesn't mutate the host — it only
   * reports the intent.
   */
  readonly onPinToHost?: (messages: readonly TranscriptMessageV3[]) => void;
  /**
   * Optional dismiss handler — called when the user dismisses the
   * pane (Cmd+Shift+S again, or Esc when the pane has focus).
   * Implementation-wise AppV3 owns the keystroke binding; this prop
   * is here so test renders can wire a spy.
   */
  readonly onDismiss?: () => void;
}

// ── Width helpers ────────────────────────────────────────────────────

interface PaneGeometry {
  /** Pane width in cells. */
  readonly width: number;
  /** Whether to render as a side-by-side pane or a full-width overlay. */
  readonly fullWidth: boolean;
}

const MIN_PANE_WIDTH = 40;

function computePaneGeometry(columns: number): PaneGeometry {
  if (columns < 80) {
    // Below 80 cols we don't try to split — render as a full-width
    // overlay panel so the content stays readable. The "side pane"
    // metaphor breaks under 80 cols; honest fallback (QB#6).
    return { width: Math.max(columns, MIN_PANE_WIDTH), fullWidth: true };
  }
  const ideal = Math.floor(columns / 2);
  const width = Math.max(MIN_PANE_WIDTH, Math.min(ideal, columns - MIN_PANE_WIDTH));
  return { width, fullWidth: false };
}

// ── Snapshot row ─────────────────────────────────────────────────────

function SnapshotRow({
  message,
  tierGlyph,
  toneText,
  toneMuted,
}: {
  readonly message: TranscriptMessageV3;
  readonly tierGlyph: string;
  readonly toneText: string;
  readonly toneMuted: string;
}): React.ReactElement {
  const firstLine = message.content.split("\n")[0] ?? "";
  return (
    <Box flexDirection="row" gap={1}>
      <Text color={toneMuted}>{tierGlyph}</Text>
      <Text color={toneMuted}>{message.role}</Text>
      <Text color={toneText}>
        {firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine}
      </Text>
    </Box>
  );
}

// ── Component ────────────────────────────────────────────────────────

export function SidePane({
  visible,
  snapshotMessages,
  localMessages,
  profile,
  title = "Side Fork",
  children,
  columnsOverride,
  onPinToHost,
  onDismiss,
}: SidePaneProps): React.ReactElement | null {
  const { tone } = useThemeTone();
  const widthCtx = useTerminalWidth();
  const effectiveColumns =
    typeof columnsOverride === "number" && columnsOverride > 0 ? columnsOverride : widthCtx.columns;
  const glyphs = glyphsForTier(profile.tier);

  if (!visible) return null;

  const geometry = computePaneGeometry(effectiveColumns);
  // For test ergonomics we surface the pin / dismiss callbacks via the
  // existence channel — callers without keystroke wiring can still
  // exercise the rebind contract from the prop interface. The handlers
  // themselves run on the AppV3 side via the slash router; the pane
  // body lights up the existence-of-handler with a hint footer so
  // users know whether the pin path is wired.
  const hasPin = typeof onPinToHost === "function";
  const hasDismiss = typeof onDismiss === "function";

  return (
    <Box
      flexDirection="column"
      borderStyle={profile.tier === "C" ? "single" : "round"}
      borderColor={tone.primary}
      paddingX={1}
      width={geometry.fullWidth ? "100%" : geometry.width}
    >
      {/* Header — title + glyph indicator */}
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexDirection="row" gap={1}>
          <Text color={tone.primary} bold>
            {glyphs.gutterAccent}
          </Text>
          <Text color={tone.primary} bold>
            {title}
          </Text>
        </Box>
        <Text color={tone.muted}>
          snap {snapshotMessages.length} {glyphs.bullet} fork {localMessages.length}
        </Text>
      </Box>

      {/* Snapshot region — read-only echo of host transcript */}
      <Box flexDirection="column" marginTop={1}>
        <Text color={tone.muted} dimColor>
          ── snapshot ──
        </Text>
        {snapshotMessages.length === 0 ? (
          <Text color={tone.muted}>(empty fork)</Text>
        ) : (
          snapshotMessages
            .slice(-5)
            .map((m) => (
              <SnapshotRow
                key={`snap-${m.id}`}
                message={m}
                tierGlyph={glyphs.gutterAccent}
                toneText={tone.text}
                toneMuted={tone.muted}
              />
            ))
        )}
      </Box>

      {/* Local transcript — what the user has typed inside the pane */}
      <Box flexDirection="column" marginTop={1}>
        <Text color={tone.muted} dimColor>
          ── fork transcript ──
        </Text>
        {localMessages.length === 0 ? (
          <Text color={tone.muted}>(no local turns yet)</Text>
        ) : (
          localMessages.map((m) => (
            <SnapshotRow
              key={`local-${m.id}`}
              message={m}
              tierGlyph={glyphs.gutterAccent}
              toneText={tone.text}
              toneMuted={tone.muted}
            />
          ))
        )}
      </Box>

      {/* Composer slot — AppV3 mounts the in-pane PromptInput here */}
      <Box flexDirection="column" marginTop={1}>
        {children}
      </Box>

      {/* Footer hint */}
      <Box flexDirection="row" marginTop={1} gap={1}>
        <Text color={tone.muted} dimColor>
          {hasPin ? "/pin → host" : "/pin (not wired)"}
        </Text>
        <Text color={tone.border}>{glyphs.bullet}</Text>
        <Text color={tone.muted} dimColor>
          {hasDismiss ? "Cmd+Shift+S close" : "Cmd+Shift+S (not wired)"}
        </Text>
      </Box>
    </Box>
  );
}

// ── Event constant — exported for AppV3 wire ─────────────────────────

/**
 * Runtime event name AppV3 broadcasts when the keystroke fires. We
 * export the literal here so the slash-command handler and the
 * keybinding bindings can share the same source-of-truth string.
 */
export const SIDE_TOGGLE_EVENT = "wotann:side-toggle" as const;

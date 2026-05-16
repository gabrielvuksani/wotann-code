/**
 * ComposerFrame — the ONE bordered surface in the v2 TUI shell.
 *
 * Replaces the legacy "two stacked bordered components" arrangement
 * (UnifiedStatusBar at the top + PromptInput's own round border at the
 * bottom) with a single rounded outer frame that owns BOTH the status
 * row AND the composer (textarea).
 *
 * Layout (full design rationale at
 * `docs/audit-2026-05-15/tui-revamp-design.md` §3 Proposal C):
 *
 *   ╭──────────────────────────────────────────────────────────╮
 *   │  {status}                                                │
 *   ├──────────────────────────────────────────────────────────┤
 *   │  {children}                                              │
 *   ╰──────────────────────────────────────────────────────────╯
 *
 * The horizontal rule between the status row and the child is drawn
 * with `tone.gutter` (muted) using the `glyph.ruleHorizontal` token,
 * so a future glyph swap is a single-token change.
 *
 * Streaming behaviour: when `isStreaming === true`, the outer border
 * color flips to `tone.streamingBorder` (palette.success). The pulsing
 * dot already lives inside `StatusRow`; the frame-flip stacks the
 * signal so a user glancing at either surface picks up the state.
 *
 * Hard rules honoured (§4.5):
 *   - One bordered surface on screen at a time. Cards inside the
 *     transcript are forbidden — the transcript scrolls borderless
 *     above this frame.
 *   - No background colors except in HeroSplash. The frame border is
 *     a foreground rule; the body is unfilled.
 *   - No emoji.
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

export interface ComposerFrameProps {
  /**
   * Top-of-frame status content. Typically a `<StatusRow />` instance,
   * but accepts any ReactNode so the frame can be reused for non-status
   * supplemental info (e.g. a "queued message" pill row) later.
   */
  readonly status: React.ReactNode;
  /**
   * The textarea / prompt content rendered below the rule. Typically
   * a `<PromptInput />` instance (the legacy composer stays since its
   * useInput / slash popup / Esc-Esc / persistent history logic is
   * still the single source of truth for input handling — V9 QB#2:
   * resurrect, don't rebuild).
   */
  readonly children: React.ReactNode;
  /**
   * Streaming state. When true, the frame border flips to
   * `tone.streamingBorder` so a glance at either status or input zone
   * picks up that the runtime is producing output.
   */
  readonly isStreaming?: boolean;
  /**
   * Terminal column count — passed through to the horizontal rule so it
   * spans the inner frame width. Defaults to `process.stdout.columns`.
   */
  readonly columns?: number;
}

/**
 * Resolve the live terminal width. Mirrors the helper in StatusRow —
 * we keep them inlined per component instead of hoisting to a shared
 * util because each file's collapse story is intentionally local.
 */
function resolveColumns(override: number | undefined): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const live = process.stdout?.columns;
  if (typeof live === "number" && Number.isFinite(live) && live > 0) {
    return Math.floor(live);
  }
  return 80;
}

export function ComposerFrame({
  status,
  children,
  isStreaming = false,
  columns,
}: ComposerFrameProps): React.ReactElement {
  const { tone } = useThemeTone();
  const borderColor = isStreaming ? tone.streamingBorder : tone.primary;
  const cols = resolveColumns(columns);
  // The outer frame consumes 2 cols (1 char border + 1 col paddingX)
  // on each side. The inner content area is therefore cols - 4. We
  // clamp to a sane floor so a 30-col terminal still gets a visible
  // rule rather than a negative-length string.
  const innerWidth = Math.max(8, cols - 4);
  const ruleString = glyph.ruleHorizontal.repeat(innerWidth);

  return (
    <Box
      borderStyle="round"
      borderColor={borderColor}
      paddingX={1}
      paddingY={0}
      flexDirection="column"
    >
      <Box width="100%">{status}</Box>
      {/* Horizontal rule — single `─` glyph spanning the inner width.
          Drawn in `tone.gutter` so it reads as a hairline divider rather
          than a heavy band. Inside the rounded frame this approximates
          the `├───┤` look without needing Ink to expose middle-junction
          glyphs (which it doesn't). */}
      <Box>
        <Text color={tone.gutter}>{ruleString}</Text>
      </Box>
      <Box width="100%">{children}</Box>
    </Box>
  );
}

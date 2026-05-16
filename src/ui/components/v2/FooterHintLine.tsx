/**
 * FooterHintLine — single-line dim hint row rendered BELOW the v2
 * ComposerFrame.
 *
 * Lineage: this is the TS port of Codex's `single_line_footer_layout`
 * (Codex Rust, `bottom_pane/footer.rs:296+`) — the "if it can't fit,
 * drop content; never wrap" pattern.
 *
 * State machine (drives content; one mode is active at a time):
 *
 *   idle        → `? shortcuts · @ files · / commands · Esc Esc edit prev`
 *   streaming   → `Generating... (Ns) Ctrl+C interrupt · Esc cancel`
 *   hasDraft    → `Tab to queue · Enter to send`
 *   escPrimed   → `Esc again to cancel session`
 *   quitConfirm → `Ctrl+C again to quit`
 *
 * Width-aware fallback: each state ships a chain of progressively
 * tighter strings (full → medium → tight). The first one that fits
 * the available width wins. Anything narrower than the tight string
 * is truncated with an ellipsis — wrap is never allowed (hard rule §4.5).
 *
 * Streaming elapsed-seconds counter: only updated every second via a
 * single interval; mounted only while `state === "streaming"` so the
 * timer is cleaned up the instant the stream finishes.
 */

import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";

export type FooterHintState = "idle" | "streaming" | "hasDraft" | "escPrimed" | "quitConfirm";

export interface FooterHintLineProps {
  /** Which hint message to render. */
  readonly state: FooterHintState;
  /**
   * When `state === "streaming"`, the timestamp (ms) of when streaming
   * began. Used to render the "(Ns)" elapsed counter. Omit on idle.
   */
  readonly streamingStartedAt?: number;
  /**
   * Terminal column count — drives the "drop tail content first"
   * collapse algorithm. Defaults to `process.stdout.columns`.
   */
  readonly columns?: number;
}

/**
 * Strings for each state, ordered widest-to-narrowest. The first
 * string in each array that fits gets rendered. The last entry is
 * the absolute minimum — if even that doesn't fit, we truncate it
 * with `…` so the row remains single-line.
 *
 * No emoji. No Unicode beyond the bullet/middle-dot/horizontal-ellipsis
 * (terminal-width-safe on all measured TTYs).
 */
const IDLE_HINTS = [
  "? shortcuts · @ files · / commands · Esc Esc edit prev",
  "? shortcuts · @ files · / commands",
  "? shortcuts · / commands",
  "? shortcuts",
] as const;

const STREAMING_HINTS = ["Ctrl+C interrupt · Esc cancel", "Ctrl+C interrupt", "Ctrl+C"] as const;

const HAS_DRAFT_HINTS = [
  "Tab to queue · Enter to send",
  "Tab queue · Enter send",
  "Enter send",
] as const;

const ESC_PRIMED_HINTS = [
  "Esc again to cancel session",
  "Esc again to cancel",
  "Esc cancels",
] as const;

const QUIT_CONFIRM_HINTS = ["Ctrl+C again to quit", "Ctrl+C to quit", "Quit?"] as const;

function hintsForState(state: FooterHintState): readonly string[] {
  switch (state) {
    case "idle":
      return IDLE_HINTS;
    case "streaming":
      return STREAMING_HINTS;
    case "hasDraft":
      return HAS_DRAFT_HINTS;
    case "escPrimed":
      return ESC_PRIMED_HINTS;
    case "quitConfirm":
      return QUIT_CONFIRM_HINTS;
  }
}

/** Pick the widest hint string that fits the budget. Falls back to truncating. */
function pickHint(hints: readonly string[], budget: number): string {
  for (const h of hints) {
    if (h.length <= budget) return h;
  }
  const last = hints[hints.length - 1] ?? "";
  if (budget <= 1) return "…";
  // Single-line invariant — never wrap. Cut to budget-1 and append `…`.
  return last.length <= budget ? last : `${last.slice(0, Math.max(0, budget - 1))}…`;
}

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

/**
 * Hook — derive the current elapsed-seconds string for the streaming
 * prefix. Only runs while streaming is active; the timer is unmounted
 * the instant `state` changes.
 */
function useStreamingPrefix(state: FooterHintState, startedAt: number | undefined): string {
  const [elapsed, setElapsed] = useState(() => {
    if (state !== "streaming" || startedAt === undefined) return 0;
    return Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  });
  useEffect(() => {
    if (state !== "streaming" || startedAt === undefined) {
      setElapsed(0);
      return undefined;
    }
    setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const id = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [state, startedAt]);
  return state === "streaming" ? `Generating... (${elapsed}s) ` : "";
}

export function FooterHintLine({
  state,
  streamingStartedAt,
  columns,
}: FooterHintLineProps): React.ReactElement {
  const { tone } = useThemeTone();
  const cols = resolveColumns(columns);
  const prefix = useStreamingPrefix(state, streamingStartedAt);
  // Padding-aware budget: ComposerFrame above renders with paddingX=1,
  // and the footer hint sits below it without padding. Reserve a small
  // safety margin so the row never visually crowds the terminal edge.
  const budget = Math.max(8, cols - 2 - prefix.length);
  const hint = pickHint(hintsForState(state), budget);

  // Tone: warn for escPrimed/quitConfirm to flag intent; muted (dim)
  // everywhere else so the hint reads as ambient guidance.
  const color = state === "escPrimed" || state === "quitConfirm" ? tone.warning : tone.muted;
  const prefixColor = state === "streaming" ? tone.success : tone.muted;

  return (
    <Box paddingX={1}>
      <Text color={prefixColor}>{prefix}</Text>
      <Text color={color} dimColor={state === "idle" || state === "hasDraft"}>
        {hint}
      </Text>
    </Box>
  );
}

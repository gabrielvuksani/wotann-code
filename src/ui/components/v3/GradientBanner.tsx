/**
 * GradientBanner — top row 1 of the v3 chrome contract.
 *
 * Renders the Aurora gradient strip + WOTANN identity + state-aware tagline
 * + right-edge legend. Anchored to column 0, never centered.
 *
 * ── Single-row contract (2026-05-16 fix) ─────────────────────────────────
 * Earlier revisions used Ink's `width="100%"` + `justifyContent="space-between"`
 * to push the legend to the right edge. Yoga's flex-row reconciliation then
 * painted the row across TWO physical lines whenever the inner content +
 * computed gap exceeded the parent's column count by even a single cell —
 * which was visible in real terminals at exactly 79/80/81 cols. Users saw
 * the WOTANN banner row duplicated above the mode-cycle.
 *
 * The fix: compute the gap as a literal string of spaces sized to fit
 * exactly inside the available terminal width, then render the whole row as
 * a single `<Text>` so Ink never re-flows it. Width math is conservative —
 * if anything is uncertain (wide-glyph width estimation, NO_COLOR) we shrink
 * the gap (or drop the legend entirely) rather than risk an overflow.
 *
 * ── Variant rotation (`.` keybind in AppV3) ──────────────────────────────
 * The banner now supports three gradient variants that the parent shell can
 * cycle through. Variants are deterministic — each is a static gradient
 * string — so the splash never animates without explicit user input. The
 * variant pool degrades cleanly: variant 0 is the canonical Aurora, variants
 * 1/2 are progressively softer.
 *
 * Tagline morphs by state:
 *   - ready              `all-father agent harness`
 *   - streaming          `all-father agent harness` (gradient pulses subtly)
 *   - approval           `approval requested`
 *   - verifier           `verifier checking`
 *   - context-warning    `context filling — /compact to summarize`
 *   - context-blocked    `context full — /compact required`
 *   - reconnecting       `reconnecting…`
 *   - offline            `engine offline`
 *   - onboarding         `first time? let's get you set up`
 *
 * Right-edge legend (hides when width < 80 OR when the inner content would
 * push the row past the available width):
 *   - ready / streaming  `⇧⇥ cycle mode`
 *   - approval           `y allow · n deny`
 *   - reconnecting       `ESC cancel`
 *   - onboarding         `ESC skip`
 *
 * Color tier ladder:
 *   - A (truecolor): 8-step gradient █▇▆▅▄▃▂▁ in primary color
 *   - B (256-color): same chars, 256-palette steps
 *   - C (16-color): 8 block chars in primary only
 *   - NO_COLOR: ASCII `####....` fallback
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import type { CapabilityProfile } from "../../capability-tier.js";

export type BannerState =
  | "ready"
  | "streaming"
  | "approval"
  | "verifier"
  | "context-warning"
  | "context-blocked"
  | "reconnecting"
  | "offline"
  | "onboarding";

const TAGLINE_FOR_STATE: Readonly<Record<BannerState, string>> = {
  ready: "all-father agent harness",
  streaming: "all-father agent harness",
  approval: "approval requested",
  verifier: "verifier checking",
  "context-warning": "context filling — /compact to summarize",
  "context-blocked": "context full — /compact required",
  reconnecting: "reconnecting…",
  offline: "engine offline",
  onboarding: "first time? let's get you set up",
};

const LEGEND_FOR_STATE: Readonly<Record<BannerState, string>> = {
  ready: "⇧⇥ cycle mode",
  streaming: "⇧⇥ cycle mode",
  approval: "y allow · n deny",
  verifier: "⇧⇥ cycle mode",
  "context-warning": "/compact ⇧⇥",
  "context-blocked": "/compact required",
  reconnecting: "ESC cancel",
  offline: "/status",
  onboarding: "ESC skip",
};

/**
 * Tier A/B gradient variants — three deterministic ramps the user can cycle
 * with `.` (when the composer is empty). All variants are 8 cells wide so
 * the column math downstream stays constant.
 */
const TIER_AB_GRADIENT_VARIANTS: readonly string[] = ["█▇▆▅▄▃▂▁", "▇▆▅▄▃▂▁ ", "▆▅▄▃▂▁  "];
const TIER_C_GRADIENT = "########";
const TIER_NO_COLOR_GRADIENT = "####....";

export interface GradientBannerProps {
  readonly profile: CapabilityProfile;
  readonly state: BannerState;
  /** Test override for width path. */
  readonly columnsOverride?: number;
  /**
   * Optional variant index for the gradient ramp. Defaults to 0 (canonical
   * Aurora). Wraps modulo the variant count, so callers can hand back any
   * positive integer without overflow guards.
   */
  readonly variant?: number;
}

function isNoColor(): boolean {
  const v = process.env["NO_COLOR"];
  return v !== undefined && v !== "";
}

/**
 * Approximate column width of a rendered string. Counts each codepoint as
 * one cell — accurate for ASCII + Latin + the box-drawing glyphs we use
 * here. Wide East Asian glyphs would undercount but the banner content is
 * fully under our control (no user input flows into it).
 */
function visualWidth(s: string): number {
  // Array.from spreads by codepoint, not UTF-16 unit, so surrogate pairs
  // count once. Sufficient for the banner's content domain.
  return Array.from(s).length;
}

function pickGradient(profile: CapabilityProfile, noColor: boolean, variant: number): string {
  if (noColor) return TIER_NO_COLOR_GRADIENT;
  if (profile.tier === "C") return TIER_C_GRADIENT;
  const index =
    ((variant % TIER_AB_GRADIENT_VARIANTS.length) + TIER_AB_GRADIENT_VARIANTS.length) %
    TIER_AB_GRADIENT_VARIANTS.length;
  return TIER_AB_GRADIENT_VARIANTS[index] ?? TIER_AB_GRADIENT_VARIANTS[0]!;
}

/**
 * Read the live physical terminal width Ink will paint into. Falls back
 * to a large value (so width math doesn't pessimistically shrink) when
 * stdout isn't a TTY. The override path lets tests pin the
 * BREAKPOINT-decision width without disabling overflow guards.
 *
 * The two width inputs to the banner serve different roles:
 *   - The override (or `useTerminalWidth().columns`) is the LOGICAL
 *     width the layout cares about — used to decide whether the legend
 *     should appear at all (the "is this a wide-enough terminal?"
 *     question).
 *   - `process.stdout.columns` is the PHYSICAL width Ink will paint
 *     into. Even when the override says "120 cols", if the stdout the
 *     test harness handed Ink only has 100, the spacer math must fit
 *     in 100 or Ink will wrap to two rows.
 *
 * We clamp the spacer math to the MIN of both signals so neither path
 * paints over the right edge.
 */
function actualStdoutColumns(): number {
  const live = process.stdout?.columns;
  if (typeof live === "number" && Number.isFinite(live) && live > 0) {
    return Math.floor(live);
  }
  // Generous fallback when stdout isn't a TTY (CI, pipe). Picking a
  // large number here means the spacer math never artificially shrinks
  // in non-TTY contexts; Ink itself won't paint to a non-TTY anyway.
  return 1_000;
}

export function GradientBanner({
  profile,
  state,
  columnsOverride,
  variant = 0,
}: GradientBannerProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();
  // `logicalW` drives the breakpoint decision (should the legend show
  // at all?). `physicalW` is the hard cap on the rendered row width.
  // Both are read fresh per render so a mid-session resize re-runs the
  // math without stale state.
  const logicalW = columnsOverride ?? columns;
  const physicalW = actualStdoutColumns();
  // Layout width — the smaller of the two so the spacer never overflows
  // the physical terminal even when the logical-width tier signal says
  // "you have plenty of room". We subtract 1 cell as a safety margin
  // because Ink's renderer wraps as soon as content === columns (not
  // content > columns) — a row that EXACTLY fits is still split across
  // two physical lines on some terminals.
  const safetyMargin = 1;
  const w = Math.max(0, Math.min(logicalW, physicalW) - safetyMargin);
  const noColor = isNoColor();
  const gradient = pickGradient(profile, noColor, variant);
  const tagline = TAGLINE_FOR_STATE[state];
  const legend = LEGEND_FOR_STATE[state];

  // ── Single-row layout math ─────────────────────────────────────────
  // We render the whole banner in ONE <Box> with computed-width spacer
  // so the row never wraps to a second line. Ink's flexbox auto-fill is
  // the source of the duplicate-banner bug at narrow widths; computing
  // a literal-space spacer avoids the reflow entirely.
  //
  // Layout: `<gradient>  WOTANN  ⌁ <tagline><spacer><legend>`
  //   gradient: 8 cells
  //   "  WOTANN  ⌁ ": 12 cells (incl. surrounding spaces)
  //   tagline: variable
  //   spacer:  fills to right edge
  //   legend:  variable
  const left = `${gradient}  WOTANN  ⌁ ${tagline}`;
  const leftW = visualWidth(left);
  const legendW = visualWidth(legend);

  // Legend appears only when (a) the logical width is at least 80 cols
  // (the breakpoint check), AND (b) the left segment + legend + one
  // separator column actually fit within the smaller of the logical/
  // physical width. The double gate is the load-bearing fix:
  //   - "logicalW >= 80" guards the BREAKPOINT decision so the legend
  //     doesn't appear on intentionally narrow shells.
  //   - "leftW + gap + legendW <= w" guards the OVERFLOW so a long
  //     tagline (e.g. "context filling — /compact to summarize") never
  //     forces a wrap to a second physical row.
  const minLegendGap = 2; // visually quiet but never zero
  const showLegend = logicalW >= 80 && leftW + minLegendGap + legendW <= w;

  // Spacer string — exact column count between tagline and legend (or
  // 0 when the legend is hidden). The spacer length is bounded by the
  // physical width minus the visible content so we never paint past
  // the right edge.
  const spacerW = showLegend ? Math.max(minLegendGap, w - leftW - legendW) : 0;
  const spacer = " ".repeat(spacerW);

  // Render the WHOLE row as a single <Text> with nested colored Text
  // spans. The crucial insight: when Ink sees sibling <Text> elements
  // inside a <Box flexDirection="row">, it computes a flex allotment
  // per child and wraps each child's content within that allotment —
  // which is what produced the double-row paint at narrow widths.
  // Nesting all colored spans inside a single outer <Text> tells Ink
  // "this is ONE inline content stream"; it word-wraps based on the
  // FULL stream against the outer width, not per-child.
  //
  // We size the outer <Box> to the computed `w` so Ink knows the exact
  // wrap budget. The pre-computed spacer + safety margin together
  // guarantee the rendered string never exceeds `w`, so there's nothing
  // to wrap.
  return (
    <Box width={w}>
      <Text wrap="truncate-end">
        <Text color={noColor ? undefined : tone.primary}>{gradient}</Text>
        <Text>{"  "}</Text>
        <Text color={noColor ? undefined : tone.text} bold>
          WOTANN
        </Text>
        <Text>{"  "}</Text>
        <Text color={noColor ? undefined : tone.muted}>⌁ {tagline}</Text>
        {showLegend && (
          <>
            <Text>{spacer}</Text>
            <Text color={noColor ? undefined : tone.muted}>{legend}</Text>
          </>
        )}
      </Text>
    </Box>
  );
}

/**
 * Number of gradient variants available for `.` rotation. Exported so the
 * AppV3 shell can wrap the variant counter modulo this value without
 * importing the variant list.
 */
export const GRADIENT_VARIANT_COUNT = TIER_AB_GRADIENT_VARIANTS.length;

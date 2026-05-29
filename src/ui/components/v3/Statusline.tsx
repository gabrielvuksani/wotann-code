/**
 * Statusline — user-configurable v3 status bar.
 *
 * Distinct from `StatusBar.tsx` (the pre-existing v3 status row that
 * renders a FIXED layout of model+gauge+mode+cost), this Statusline
 * is the new W14 deliverable: it surfaces a USER-CHOSEN ordered list
 * of segments from `statusline-config.ts`. The two components coexist
 * — `StatusBar` is the chrome-contract row that AppV3 reserves; this
 * `Statusline` is the OPT-IN extra bar rendered above the composer
 * when the user runs `/statusline`.
 *
 * Default segment ladder (per W14 spec):
 *   model · effort · sandbox · branch+dirty · tokens/context% · $burn · goal · uptime
 *
 * Width behaviour:
 *   - wide (≥120): every requested segment renders inline
 *   - standard (80-119): segments render inline; goal / uptime
 *     truncated at 20 cols
 *   - narrow (60-79): drop the goal + uptime tail
 *   - tight (<60): drop everything except the first 3 segments
 *
 * Quality bars:
 *   QB#1 immutability: pure FC; `useMemo` on the segment list keeps
 *        the render pipeline stable when only siblings update.
 *   QB#6 honest fallback: empty values render as `—` (em-dash) rather
 *        than disappearing. A "tokens" segment with `total=0` shows
 *        `tokens ?/?` instead of a broken percent.
 *   QB#7 per-call state: no module-level caches; props drive every
 *        cell.
 */

import React, { useMemo } from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { glyphsForTier } from "../../theme/tokens-v3.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import { DEFAULT_SEGMENTS, type StatuslineSegment } from "../../statusline-config.js";

// ── Props ────────────────────────────────────────────────────────────

export interface StatuslineProps {
  /** Profile drives the glyph set (Tier C falls back to ASCII bullets). */
  readonly profile: CapabilityProfile;
  /** Active segments — defaults to W14's full ladder. */
  readonly segments?: readonly StatuslineSegment[];

  // ── Segment data ───────────────────────────────────────────────────
  readonly model?: string;
  readonly effort?: string;
  readonly sandbox?: string;
  readonly branch?: string;
  readonly dirty?: boolean;
  readonly tokensUsed?: number;
  readonly tokensTotal?: number;
  readonly cost?: number;
  readonly goal?: string;
  /** Session uptime in milliseconds. */
  readonly uptimeMs?: number;

  /** Optional pinned width override (tests). */
  readonly columnsOverride?: number;
}

// ── Formatting helpers ───────────────────────────────────────────────

function formatPercent(used: number, total: number): string {
  if (total <= 0 || !Number.isFinite(total)) return "—";
  const pct = Math.max(0, Math.min(100, Math.round((used / total) * 100)));
  return `${pct}%`;
}

function formatTokens(used: number, total: number): string {
  // Value-only — the segment renderer already prepends the "tokens" label
  // (spec.key + " " + spec.text). Returning "tokens X" produced
  // "tokens tokens X" in the rendered bar (visible in TUI snapshot
  // 2026-05-22 against v0.5.73 dist).
  if (total <= 0 || !Number.isFinite(total)) {
    if (!Number.isFinite(used) || used <= 0) return "?";
    return compactNumber(used);
  }
  return `${compactNumber(used)} (${formatPercent(used, total)})`;
}

function compactNumber(n: number): string {
  if (!Number.isFinite(n)) return "?";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatCost(cost: number | undefined): string {
  if (cost === undefined || !Number.isFinite(cost) || cost < 0) return "$—";
  if (cost === 0) return "$0.00";
  if (cost >= 1) return `$${cost.toFixed(2)}`;
  if (cost >= 0.01) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(4)}`;
}

function formatUptime(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  // Minute-granularity: session uptime is ambient, so the clock that feeds
  // this ticks at 10s (P2 idle-flicker fix) and we never render seconds —
  // a seconds display would step visibly at the coarse cadence. Sub-minute
  // reads "<1m".
  const totalMinutes = Math.floor(ms / 60_000);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0) return `${h}h${m.toString().padStart(2, "0")}m`;
  if (m > 0) return `${m}m`;
  return `<1m`;
}

function truncateWith(value: string, max: number): string {
  if (max <= 1) return "…";
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function formatBranch(branch: string | undefined, dirty: boolean | undefined): string {
  if (branch === undefined || branch.length === 0) return "—";
  return dirty === true ? `${branch}*` : branch;
}

// ── Segment renderer ─────────────────────────────────────────────────

interface SegmentSpec {
  readonly key: StatuslineSegment;
  readonly text: string;
  readonly tone: "primary" | "muted" | "warning" | "success" | "text" | "rune";
}

function buildSegment(seg: StatuslineSegment, props: StatuslineProps): SegmentSpec {
  switch (seg) {
    case "model": {
      const text = props.model !== undefined && props.model.length > 0 ? props.model : "—";
      return { key: seg, text: truncateWith(text, 28), tone: "primary" };
    }
    case "effort": {
      const text = props.effort !== undefined && props.effort.length > 0 ? props.effort : "—";
      return { key: seg, text, tone: "rune" };
    }
    case "sandbox": {
      const text = props.sandbox !== undefined && props.sandbox.length > 0 ? props.sandbox : "—";
      return { key: seg, text, tone: "warning" };
    }
    case "branch": {
      return { key: seg, text: formatBranch(props.branch, props.dirty), tone: "muted" };
    }
    case "tokens": {
      return {
        key: seg,
        text: formatTokens(props.tokensUsed ?? 0, props.tokensTotal ?? 0),
        tone: "text",
      };
    }
    case "cost": {
      return { key: seg, text: formatCost(props.cost), tone: "muted" };
    }
    case "goal": {
      const text = props.goal !== undefined && props.goal.length > 0 ? props.goal : "—";
      return { key: seg, text: truncateWith(text, 32), tone: "success" };
    }
    case "uptime": {
      return { key: seg, text: formatUptime(props.uptimeMs), tone: "muted" };
    }
  }
}

// ── Width adaptation ─────────────────────────────────────────────────

function trimSegmentsForWidth(
  segments: readonly StatuslineSegment[],
  columns: number,
): readonly StatuslineSegment[] {
  // Tight: keep first 3 only — usually [model, effort, sandbox] which
  // are the most operationally important.
  if (columns < 60) return segments.slice(0, 3);
  // Narrow: drop the trailing goal + uptime so the bar fits.
  if (columns < 80) {
    return segments.filter((s) => s !== "goal" && s !== "uptime");
  }
  // Standard / wide — render the full ladder.
  return segments;
}

// ── Component ────────────────────────────────────────────────────────

export function Statusline({
  profile,
  segments = DEFAULT_SEGMENTS,
  columnsOverride,
  ...data
}: StatuslineProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();
  const effectiveColumns =
    typeof columnsOverride === "number" && columnsOverride > 0 ? columnsOverride : columns;
  const glyphs = glyphsForTier(profile.tier);

  const finalSegments = useMemo(
    () => trimSegmentsForWidth(segments, effectiveColumns),
    [segments, effectiveColumns],
  );

  const specs = useMemo(
    () => finalSegments.map((seg) => buildSegment(seg, { profile, segments, ...data })),
    [finalSegments, profile, segments, data],
  );

  if (specs.length === 0) {
    // Honest fallback (QB#6) — render a placeholder rather than
    // collapsing the bar entirely so layout reservations stay stable.
    return (
      <Box flexDirection="row">
        <Text color={tone.muted}>(no statusline segments)</Text>
      </Box>
    );
  }

  // Render the whole bar as a single horizontal `<Text>` so Ink's
  // flex layout doesn't wrap individual segments to their own column.
  // Each segment is `<label> <value>` with the separator glyph between.
  const colorMap: Record<SegmentSpec["tone"], string> = {
    primary: tone.primary,
    muted: tone.muted,
    warning: tone.warning,
    success: tone.success,
    text: tone.text,
    rune: tone.rune,
  };
  return (
    <Box flexDirection="row">
      <Text>
        {specs.map((spec, idx) => {
          const isLast = idx === specs.length - 1;
          return (
            <Text key={`statusline-${spec.key}`}>
              <Text color={tone.muted}>{spec.key}</Text>
              <Text> </Text>
              <Text color={colorMap[spec.tone]} bold={spec.tone === "primary"}>
                {spec.text}
              </Text>
              {!isLast && <Text color={tone.border}> {glyphs.separator} </Text>}
            </Text>
          );
        })}
      </Text>
    </Box>
  );
}

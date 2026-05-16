/**
 * StatusRow — single-line dense status row rendered INSIDE the v2
 * ComposerFrame (composer-frame redesign, Proposal C, §3 of the
 * audit doc at `docs/audit-2026-05-15/tui-revamp-design.md`).
 *
 * Replaces the legacy `UnifiedStatusBar` in the v2 shell. The semantics
 * (gauge + model + mode + cost + R/E/B aggregate) are preserved so
 * muscle memory carries over.
 *
 * ── Why this is NOT a Box-wrapper around UnifiedStatusBar ─────────
 *
 * 1. UnifiedStatusBar owns its own rounded border (`borderStyle="single"`)
 *    which violates the v2 rule "one bordered surface on screen at a
 *    time." The frame is the composer, so the status row must be
 *    borderless.
 *
 * 2. We need width-aware collapse — at <60 cols the segment list must
 *    drop to `gauge + mode` to keep the row single-line. Codex's
 *    `single_line_footer_layout` is the reference; this is a TS port.
 *
 * Width tiers (from spec §4.4 + §3 Proposal C):
 *   ≥80 cols  → full: gauge + % + model + mode + cost + R·E·B
 *   60-79 cols → medium: gauge + model + mode + cost
 *   <60 cols  → tight: gauge + mode
 */

import React from "react";
import { Box, Text } from "ink";
import type { ProviderName } from "../../../core/types.js";
import { glyph, rune, type Tone } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import { GradientBar, Pill, type StatusVariant } from "../primitives/index.js";

export interface StatusRowProps {
  // Identity
  readonly model: string;
  readonly provider: ProviderName;
  readonly mode?: string;
  // Context
  readonly usedTokens: number;
  readonly maxTokens: number;
  // Activity
  readonly costUsd: number;
  readonly reads: number;
  readonly edits: number;
  readonly bashCalls: number;
  // State
  readonly isStreaming?: boolean;
  readonly roeSessionActive?: boolean;
  /**
   * Terminal column count — drives the width-aware collapse algorithm.
   * Defaults to `process.stdout.columns` so callers don't have to
   * thread it through. Provide explicitly in tests for deterministic
   * snapshots.
   */
  readonly columns?: number;
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

function severityFromContextPct(pct: number, tone: Tone): string {
  if (pct < 50) return tone.success;
  if (pct < 80) return tone.warning;
  return tone.error;
}

function severityFromCost(cost: number, tone: Tone): string {
  if (cost < 0.1) return tone.muted;
  if (cost < 1) return tone.text;
  if (cost < 5) return tone.warning;
  return tone.error;
}

function modeVariant(mode: string): StatusVariant {
  switch (mode) {
    case "plan":
    case "interview":
    case "review":
      return "info";
    case "auto":
    case "autonomous":
      return "ok";
    case "bypass":
    case "guardrails-off":
    case "exploit":
      return "fail";
    case "acceptEdits":
    case "focus":
    case "teach":
      return "running";
    default:
      return "idle";
  }
}

/**
 * Three-tier collapse ladder. Names mirror the spec verbiage; the
 * `full` tier is the only one that shows the R·E·B aggregate.
 */
type StatusTier = "full" | "medium" | "tight";

function pickTier(columns: number): StatusTier {
  if (columns >= 80) return "full";
  if (columns >= 60) return "medium";
  return "tight";
}

/**
 * Resolve the live terminal width with sane fallbacks. `process.stdout`
 * isn't always a TTY (think CI / pipes) so we treat 80 as the canonical
 * default — it lands the row at the `full` tier on any TTY ≥80 cols and
 * matches what the legacy bar assumed when columns were unknown.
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

export function StatusRow(props: StatusRowProps): React.ReactElement {
  const { tone } = useThemeTone();
  const {
    model,
    provider,
    mode = "default",
    usedTokens,
    maxTokens,
    costUsd,
    reads,
    edits,
    bashCalls,
    isStreaming = false,
    roeSessionActive = false,
    columns,
  } = props;

  const contextPct = maxTokens > 0 ? Math.round((usedTokens / maxTokens) * 100) : 0;
  const accentColor = severityFromContextPct(contextPct, tone);
  const variant = modeVariant(mode);
  const tier = pickTier(resolveColumns(columns));

  // Strip vendor prefixes (gpt-/claude-) — same compaction the legacy
  // bar performed so the model column stays readable in the dense row.
  const compactModel = model.replace("claude-", "").replace("gpt-", "");
  const hasToolActivity = reads > 0 || edits > 0 || bashCalls > 0;

  // Streaming indicator: a pulsing dot would require a timer and adds
  // visual noise inside the frame. We reuse the streaming glyph
  // (`statusActive`) but bold it instead — the ComposerFrame border
  // *also* flips to success when streaming, so the signal stacks
  // without needing an animation loop here.
  const streamingMark = isStreaming ? (
    <Text color={tone.success} bold>
      {glyph.statusActive}
    </Text>
  ) : (
    <Text color={tone.rune} bold>
      {rune.ask}
    </Text>
  );

  // Common gauge cluster — every tier opens with it.
  const gaugeCluster = (
    <Box gap={1}>
      <GradientBar tone={tone} percent={contextPct} width={12} />
      <Text color={accentColor} bold>
        {contextPct}%
      </Text>
      {tier === "full" && (
        <Text color={tone.muted}>
          ({formatTokens(usedTokens)}/{formatTokens(maxTokens)})
        </Text>
      )}
    </Box>
  );

  // Tight tier: gauge + mode pill only. The frame border still flips
  // on streaming, so we don't need to add an activity dot here.
  if (tier === "tight") {
    return (
      <Box justifyContent="space-between" width="100%">
        {gaugeCluster}
        <Pill tone={tone} label={mode} variant={variant} />
      </Box>
    );
  }

  // Medium tier: gauge + model + mode + cost. Drops the R·E·B aggregate
  // and the (used/max) raw counts to fit a 60-79 col terminal cleanly.
  if (tier === "medium") {
    return (
      <Box justifyContent="space-between" width="100%">
        {gaugeCluster}
        <Box gap={1}>
          {streamingMark}
          <Text color={tone.primary} bold>
            {compactModel}
          </Text>
          <Text color={tone.border}>·</Text>
          <Pill tone={tone} label={mode} variant={variant} />
          <Text color={tone.border}>·</Text>
          <Text color={severityFromCost(costUsd, tone)} bold={costUsd >= 1}>
            ${costUsd.toFixed(costUsd >= 10 ? 2 : 3)}
          </Text>
        </Box>
      </Box>
    );
  }

  // Full tier: gauge + identity cluster + activity cluster, mirroring
  // the legacy three-zone layout but borderless.
  return (
    <Box justifyContent="space-between" width="100%">
      {gaugeCluster}
      <Box gap={1}>
        {streamingMark}
        <Text color={tone.primary} bold>
          {compactModel}
        </Text>
        <Text color={tone.border}>·</Text>
        <Text color={tone.text}>{provider}</Text>
        <Text color={tone.border}>·</Text>
        <Pill tone={tone} label={mode} variant={variant} />
        {mode === "guardrails-off" && roeSessionActive && (
          <Pill tone={tone} label="ROE" variant="warn" />
        )}
        {mode === "guardrails-off" && !roeSessionActive && (
          <Pill tone={tone} label="NO-ROE" variant="fail" />
        )}
        <Text color={tone.border}>·</Text>
        <Text color={severityFromCost(costUsd, tone)} bold={costUsd >= 1}>
          ${costUsd.toFixed(costUsd >= 10 ? 2 : 3)}
        </Text>
        {hasToolActivity && (
          <>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted}>
              R{reads}·E{edits}·B{bashCalls}
            </Text>
          </>
        )}
      </Box>
    </Box>
  );
}

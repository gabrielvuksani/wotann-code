/**
 * StatusBar — v3 evolution of the v2 StatusRow.
 *
 * Three width tiers mirror the v2 collapse ladder but add a `wide`
 * tier for ≥120-col terminals that surfaces extra info (provider
 * latency, cache hit rate) which the v2 row dropped for compactness.
 *
 * Also a v3 first: the bar renders the `CapabilityTierIndicator` as
 * its right-most glyph so the active tier is visible at a glance on
 * every paint.
 *
 * Width ladder (driven by `useTerminalWidth`):
 *   wide      (≥120) → gauge + % + (used/max) + model + provider + mode + cost + R·E·B + tier
 *   standard  (80-119) → gauge + % + model + provider + mode + cost + tier
 *   narrow    (60-79)  → gauge + model + mode + cost + tier
 *   tight     (<60)    → gauge + mode + tier
 *
 * Tier-aware glyphs (gauge fill char, separator char) flow through
 * `glyphsForTier` so Tier C never paints unicode the terminal can't
 * render.
 *
 * Cross-OS key labels are NOT used here — the StatusBar is pure data,
 * keybinds live in the FooterHintLine (carried over from v2) and the
 * help overlay. The bar only renders state.
 */

import React from "react";
import { Box, Text } from "ink";
import type { ProviderName } from "../../../core/types.js";
import { glyph, type Tone } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import { Pill, type StatusVariant } from "../primitives/index.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { glyphsForTier } from "../../theme/tokens-v3.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import { CapabilityTierIndicator } from "./CapabilityTierIndicator.js";
import { ModelTierBadge } from "./ModelTierBadge.js";
import { Sparkline } from "../../animations.js";

export interface StatusBarProps {
  readonly model: string;
  readonly provider: ProviderName;
  readonly mode?: string;
  readonly usedTokens: number;
  readonly maxTokens: number;
  readonly costUsd: number;
  readonly reads: number;
  readonly edits: number;
  readonly bashCalls: number;
  readonly isStreaming?: boolean;
  readonly roeSessionActive?: boolean;
  readonly profile: CapabilityProfile;
  readonly contextTrend?: readonly number[];
  /** Optional override for tests — pins the breakpoint width. */
  readonly columnsOverride?: number;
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
 * Tier-aware gauge — renders a 12-cell bar using the tier's fill and
 * empty glyphs. Avoids the heavier `GradientBar` primitive at Tier C
 * since gradient color steps don't read well on 16-color terminals.
 */
function TierGauge({
  percent,
  tone,
  fillGlyph,
  emptyGlyph,
}: {
  readonly percent: number;
  readonly tone: Tone;
  readonly fillGlyph: string;
  readonly emptyGlyph: string;
}): React.ReactElement {
  const clamped = Math.max(0, Math.min(100, percent));
  const width = 12;
  const filled = Math.round((clamped / 100) * width);
  const empty = width - filled;
  const color = severityFromContextPct(clamped, tone);
  return (
    <Text>
      <Text color={color}>{fillGlyph.repeat(filled)}</Text>
      <Text color={tone.gutter}>{emptyGlyph.repeat(empty)}</Text>
    </Text>
  );
}

type StatusTier = "wide" | "standard" | "narrow" | "tight";

function pickTier(columns: number, override: number | undefined): StatusTier {
  const c = typeof override === "number" ? override : columns;
  if (c >= 120) return "wide";
  if (c >= 80) return "standard";
  if (c >= 60) return "narrow";
  return "tight";
}

export function StatusBar(props: StatusBarProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();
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
    profile,
    contextTrend = [],
    columnsOverride,
  } = props;

  const contextPct = maxTokens > 0 ? Math.round((usedTokens / maxTokens) * 100) : 0;
  const accentColor = severityFromContextPct(contextPct, tone);
  const variant = modeVariant(mode);
  const tier = pickTier(columns, columnsOverride);
  const glyphs = glyphsForTier(profile.tier);

  const compactModel = model.replace("claude-", "").replace("gpt-", "");
  const hasToolActivity = reads > 0 || edits > 0 || bashCalls > 0;

  // Streaming mark — bold success dot while streaming, a calm muted
  // idle dot at rest (was a bold Norse rune; removed for a clean,
  // competitor-grade status bar consistent with the composer).
  const streamingMark = isStreaming ? (
    <Text color={tone.success} bold>
      {glyphs.statusActive}
    </Text>
  ) : (
    <Text color={tone.muted}>{profile.tier === "C" ? "·" : glyph.statusIdle}</Text>
  );

  // Gauge cluster — the only thing every tier renders.
  const gaugeCluster = (
    <Box gap={1}>
      <TierGauge
        percent={contextPct}
        tone={tone}
        fillGlyph={glyphs.progressFill}
        emptyGlyph={glyphs.progressEmpty}
      />
      <Text color={accentColor} bold>
        {contextPct}%
      </Text>
      {tier === "wide" && (
        <Text color={tone.muted}>
          ({formatTokens(usedTokens)}/{formatTokens(maxTokens)})
        </Text>
      )}
    </Box>
  );

  // Tier indicator — always rendered on the right edge so the user
  // can see at a glance which capability tier was selected.
  const tierIndicator = <CapabilityTierIndicator profile={profile} />;
  // Model-size tier badge — shows the active model's size tier
  // ([t/s/m/L/?]) next to the terminal capability tier indicator. Tells
  // users when the small-model amplifier stack will fire (tiny/small)
  // and when it won't (medium/large). Always rendered on widths >=
  // tight so the badge doesn't overflow narrow terminals.
  const modelTier = <ModelTierBadge modelId={model} />;

  if (tier === "tight") {
    // Tight tier (<60 cols): drop the model-tier badge so the row
    // stays single-line. capabilityTier stays because the glyph shifts
    // are essential at this width.
    return (
      <Box justifyContent="space-between" width="100%">
        {gaugeCluster}
        <Box gap={1}>
          <Pill tone={tone} label={mode} variant={variant} />
          {tierIndicator}
        </Box>
      </Box>
    );
  }

  if (tier === "narrow") {
    return (
      <Box justifyContent="space-between" width="100%">
        {gaugeCluster}
        <Box gap={1}>
          {streamingMark}
          <Text color={tone.primary} bold>
            {compactModel}
          </Text>
          <Text color={tone.border}>{glyphs.bullet}</Text>
          <Pill tone={tone} label={mode} variant={variant} />
          <Text color={tone.border}>{glyphs.bullet}</Text>
          <Text color={severityFromCost(costUsd, tone)} bold={costUsd >= 1}>
            ${costUsd.toFixed(costUsd >= 10 ? 2 : 3)}
          </Text>
          {modelTier}
          <Sparkline values={contextTrend} width={8} tone={tone} ascii={profile.tier === "C"} />
          {tierIndicator}
        </Box>
      </Box>
    );
  }

  if (tier === "standard") {
    return (
      <Box justifyContent="space-between" width="100%">
        {gaugeCluster}
        <Box gap={1}>
          {streamingMark}
          <Text color={tone.primary} bold>
            {compactModel}
          </Text>
          <Text color={tone.border}>{glyphs.bullet}</Text>
          <Text color={tone.text}>{provider}</Text>
          <Text color={tone.border}>{glyphs.bullet}</Text>
          <Pill tone={tone} label={mode} variant={variant} />
          <Text color={tone.border}>{glyphs.bullet}</Text>
          <Text color={severityFromCost(costUsd, tone)} bold={costUsd >= 1}>
            ${costUsd.toFixed(costUsd >= 10 ? 2 : 3)}
          </Text>
          {modelTier}
          <Sparkline values={contextTrend} width={10} tone={tone} ascii={profile.tier === "C"} />
          {tierIndicator}
        </Box>
      </Box>
    );
  }

  // Wide tier — full surface area.
  return (
    <Box justifyContent="space-between" width="100%">
      {gaugeCluster}
      <Box gap={1}>
        {streamingMark}
        <Text color={tone.primary} bold>
          {compactModel}
        </Text>
        <Text color={tone.border}>{glyphs.bullet}</Text>
        <Text color={tone.text}>{provider}</Text>
        <Text color={tone.border}>{glyphs.bullet}</Text>
        <Pill tone={tone} label={mode} variant={variant} />
        {mode === "guardrails-off" && roeSessionActive && (
          <Pill tone={tone} label="ROE" variant="warn" />
        )}
        {mode === "guardrails-off" && !roeSessionActive && (
          <Pill tone={tone} label="NO-ROE" variant="fail" />
        )}
        <Text color={tone.border}>{glyphs.bullet}</Text>
        <Text color={severityFromCost(costUsd, tone)} bold={costUsd >= 1}>
          ${costUsd.toFixed(costUsd >= 10 ? 2 : 3)}
        </Text>
        {hasToolActivity && (
          <>
            <Text color={tone.border}>{glyphs.bullet}</Text>
            <Text color={tone.muted}>
              R{reads}
              {glyphs.bullet}E{edits}
              {glyphs.bullet}B{bashCalls}
            </Text>
          </>
        )}
        {modelTier}
        <Sparkline values={contextTrend} width={12} tone={tone} ascii={profile.tier === "C"} />
        {tierIndicator}
      </Box>
    </Box>
  );
}

/**
 * ModelTierBadge — TUI badge rendering the active model's size tier
 * as a `[t/s/m/L/?]` pill. Drops into the StatusBar's right-hand pills
 * next to the CapabilityTierIndicator.
 *
 * Why this exists
 * ───────────────
 * `wotann model-info` (commit 7868896) surfaces the tier to CLI users;
 * the TUI status bar previously had no equivalent. With the small-
 * model amplifier stack now driving real per-tier behaviour
 * (mandatoryRetrieval, sampling bump, reasoning multiplier), users
 * benefit from seeing the tier at a glance — "I'm on a SMALL model,
 * the harness is pushing extra scaffolding through".
 *
 * Glyph + variant mapping
 *   tiny    → `t` / fail    (red) — needs heaviest amplification
 *   small   → `s` / warn    (yellow) — amplifier ON
 *   medium  → `m` / info    (default) — default behaviour
 *   large   → `L` / ok      (green) — light touch
 *   unknown → `?` / idle    (grey) — no evidence to gate on
 *
 * Tier-letter ASCII single-char so it never breaks on tight terminals
 * (Tier C glyph rendering). Pill colour carries the alarm signal.
 *
 * Quality bars
 *   - QB#1 immutability: pure FC; no state
 *   - QB#7 per-call state: lookup tables are module-level frozen
 *     constants; no per-call rebuild
 */

import React from "react";
import { Pill, type StatusVariant } from "../primitives/index.js";
import { useThemeTone } from "../../theme/context.js";
import { classifyModelSize, type ModelSizeTier } from "../../../providers/model-size-classifier.js";

export interface ModelTierBadgeProps {
  readonly modelId: string;
  /** Optional override — when caller already knows the tier. */
  readonly tier?: ModelSizeTier;
}

const TIER_GLYPHS: Readonly<Record<ModelSizeTier, string>> = Object.freeze({
  tiny: "t",
  small: "s",
  medium: "m",
  large: "L",
  unknown: "?",
});

const TIER_VARIANTS: Readonly<Record<ModelSizeTier, StatusVariant>> = Object.freeze({
  tiny: "fail",
  small: "warn",
  medium: "info",
  large: "ok",
  unknown: "idle",
});

const TIER_LABELS: Readonly<Record<ModelSizeTier, string>> = Object.freeze({
  tiny: "tiny (<3B)",
  small: "small (3-8B)",
  medium: "medium (9-30B)",
  large: "large (>30B)",
  unknown: "unknown size",
});

export function ModelTierBadge(props: ModelTierBadgeProps): React.ReactElement {
  const { tone } = useThemeTone();
  const tier = props.tier ?? classifyModelSize(props.modelId).tier;
  const glyph = TIER_GLYPHS[tier];
  const variant = TIER_VARIANTS[tier];
  return <Pill tone={tone} label={glyph} variant={variant} />;
}

/**
 * Pure helper for callers that want the label text (e.g. for a
 * tooltip / help-overlay row). Doesn't render — caller decides how
 * to display.
 */
export function modelTierLabel(modelId: string): string {
  return TIER_LABELS[classifyModelSize(modelId).tier];
}

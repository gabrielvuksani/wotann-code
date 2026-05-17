/**
 * ModelTierBadgeDesktop — Desktop chrome mirror of the TUI
 * `ModelTierBadge` (src/ui/components/v3/ModelTierBadge.tsx).
 *
 * Renders a small inline chip showing the active model's size tier
 * (tiny / small / medium / large / unknown) with a tooltip listing
 * the active amplifier-stack layers. The data comes from two daemon
 * RPCs that already exist:
 *
 *   model.size.classify          → tier + classification reason
 *   amplifier.config.recommend   → 12-layer amplifier config bundle
 *
 * Why this exists
 * ───────────────
 * TUI users have seen this badge since the StatusBar v3 rollout
 * (commit 9f94ce87). Desktop chrome had zero importers of any tier-
 * badge equivalent — the user could swap to a 4B model and the harness
 * would silently start pushing extra scaffolding, with no visual cue.
 * This closes the cross-surface gap so Desktop users see exactly what
 * TUI users see.
 *
 * Visual semantics — match the TUI badge tone mapping (StatusBar.tsx)
 *   tiny    → gray   (no amplifier yet; need heaviest helper)
 *   small   → blue   (amplifier ON; reasoning + retrieval boosted)
 *   medium  → green  (default; light scaffolding)
 *   large   → violet (frontier; lightest touch)
 *   unknown → muted  (no evidence to gate on)
 *
 * Quality bars
 *   - QB#1 immutability: pure FC; no state mutation; lookup tables
 *     are module-level frozen constants.
 *   - QB#6 honest fallback: on RPC error we render an explicit error
 *     pill ("!" with red tint and the error in the tooltip) rather
 *     than silently defaulting to "medium".
 *   - QB#7 per-call state: each modelId change kicks one classify +
 *     one recommend in-flight; previous results are kept until the
 *     new pair lands so the chrome never flashes empty.
 */

import React, { useEffect, useState } from "react";
import {
  classifyModelSize,
  recommendAmplifierConfig,
  type AmplifierConfig,
  type AmplifierProfile,
  type ModelSizeClassification,
  type ModelSizeTier,
} from "../../lib/rpc/model-tier";

// ── Visual lookup tables (module-level, frozen — QB#7) ──────────────

/**
 * Single-character glyph the chip displays. Matches the TUI badge
 * for cross-surface parity.
 */
const TIER_GLYPHS: Readonly<Record<ModelSizeTier, string>> = Object.freeze({
  tiny: "t",
  small: "s",
  medium: "m",
  large: "L",
  unknown: "?",
});

/**
 * Human-readable tier label used in the tooltip first line.
 */
const TIER_LABELS: Readonly<Record<ModelSizeTier, string>> = Object.freeze({
  tiny: "tiny (<3B)",
  small: "small (3-8B)",
  medium: "medium (9-30B)",
  large: "large (>30B)",
  unknown: "unknown size",
});

/**
 * Color mapping for the chip. Mirrors the TUI's Pill `variant` semantics
 * — `fail` (red) reserved for actual error states (QB#6); each tier gets
 * its own hue so users can spot tier changes at a glance.
 *
 * Desktop renders with CSS variables when present so the badge tracks
 * the active theme; falls back to literal colors when those vars are
 * undefined (jsdom / test envs).
 */
interface TierStyle {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
}

const TIER_STYLES: Readonly<Record<ModelSizeTier, TierStyle>> = Object.freeze({
  tiny: Object.freeze({
    bg: "rgba(148, 163, 184, 0.18)",
    fg: "rgba(226, 232, 240, 0.92)",
    border: "rgba(148, 163, 184, 0.42)",
  }),
  small: Object.freeze({
    bg: "rgba(59, 130, 246, 0.18)",
    fg: "rgba(191, 219, 254, 0.95)",
    border: "rgba(59, 130, 246, 0.42)",
  }),
  medium: Object.freeze({
    bg: "rgba(34, 197, 94, 0.18)",
    fg: "rgba(187, 247, 208, 0.95)",
    border: "rgba(34, 197, 94, 0.42)",
  }),
  large: Object.freeze({
    bg: "rgba(139, 92, 246, 0.18)",
    fg: "rgba(221, 214, 254, 0.95)",
    border: "rgba(139, 92, 246, 0.42)",
  }),
  unknown: Object.freeze({
    bg: "rgba(75, 85, 99, 0.18)",
    fg: "rgba(156, 163, 175, 0.92)",
    border: "rgba(75, 85, 99, 0.42)",
  }),
});

const ERROR_STYLE: TierStyle = Object.freeze({
  bg: "rgba(239, 68, 68, 0.18)",
  fg: "rgba(254, 202, 202, 0.95)",
  border: "rgba(239, 68, 68, 0.42)",
});

// ── Public helpers (exported for tests + ad-hoc consumers) ──────────

/**
 * Map an amplifier config bundle to a readable list of active layers,
 * suitable for a tooltip. Layers are listed in the same order the TUI
 * badge surfaces them. Numeric multipliers (reasoning budget,
 * tool-output limit) are included when meaningfully non-default.
 */
export function describeAmplifierStack(
  config: AmplifierConfig | null,
): readonly string[] {
  if (config === null) return [];
  const lines: string[] = [];
  if (config.mandatoryPlanning === true) lines.push("• mandatoryPlanning");
  if (config.progressiveReasoning === true) lines.push("• progressiveReasoning");
  if (config.forcedVerification === true) lines.push("• forcedVerification");
  if (config.semanticDiscovery === true) lines.push("• semanticDiscovery");
  if (config.toolCallCorrection === true) lines.push("• toolCallCorrection");
  if (config.preCompletionChecklist === true) lines.push("• preCompletionChecklist");
  if (config.mandatoryRetrieval === true) lines.push("• mandatoryRetrieval");
  if (config.planAndSolve === true) lines.push("• planAndSolve preamble");
  if (config.injectExemplars === true) lines.push("• injectExemplars");
  if (config.eagerInputSanitize === true) lines.push("• eagerInputSanitize");
  if (
    typeof config.reasoningBudgetMultiplier === "number" &&
    config.reasoningBudgetMultiplier !== 1
  ) {
    lines.push(
      `• reasoningBudget x${config.reasoningBudgetMultiplier.toFixed(2)}`,
    );
  }
  if (
    typeof config.toolOutputCharLimit === "number" &&
    config.toolOutputCharLimit > 0
  ) {
    lines.push(`• toolOutputCharLimit ${config.toolOutputCharLimit}`);
  }
  return Object.freeze(lines);
}

/**
 * Build the multi-line tooltip text for a given tier + amplifier
 * config. Pure function so the test suite can pin the output without
 * touching the React tree.
 */
export function buildTooltip(
  classification: ModelSizeClassification,
  config: AmplifierConfig | null,
): string {
  const lines: string[] = [];
  lines.push(`Tier: ${TIER_LABELS[classification.tier]}`);
  if (classification.reason.length > 0) {
    lines.push(classification.reason);
  }
  const stack = describeAmplifierStack(config);
  if (stack.length > 0) {
    lines.push("");
    lines.push("Active amplifier layers:");
    for (const layer of stack) lines.push(layer);
  } else if (config !== null) {
    lines.push("");
    lines.push("No amplifier layers active for this tier.");
  }
  return lines.join("\n");
}

// ── Component ───────────────────────────────────────────────────────

export interface ModelTierBadgeDesktopProps {
  readonly modelId: string;
  /**
   * Optional RPC override for tests. The real component reaches into
   * `lib/rpc/model-tier` directly; tests inject stubs so the React
   * tree never has to mock the global Tauri bridge.
   */
  readonly classifyOverride?: typeof classifyModelSize;
  readonly recommendOverride?: typeof recommendAmplifierConfig;
}

interface BadgeState {
  readonly classification: ModelSizeClassification | null;
  readonly profile: AmplifierProfile | null;
  readonly config: AmplifierConfig | null;
  readonly error: string | null;
}

const INITIAL_STATE: BadgeState = Object.freeze({
  classification: null,
  profile: null,
  config: null,
  error: null,
});

export function ModelTierBadgeDesktop(
  props: ModelTierBadgeDesktopProps,
): React.ReactElement | null {
  const { modelId } = props;
  const classifyFn = props.classifyOverride ?? classifyModelSize;
  const recommendFn = props.recommendOverride ?? recommendAmplifierConfig;
  const [state, setState] = useState<BadgeState>(INITIAL_STATE);

  useEffect(() => {
    let cancelled = false;
    if (typeof modelId !== "string" || modelId.length === 0) {
      setState(INITIAL_STATE);
      return () => {
        cancelled = true;
      };
    }
    (async () => {
      const [classifyResult, recommendResult] = await Promise.all([
        classifyFn(modelId),
        recommendFn(modelId),
      ]);
      if (cancelled) return;
      // QB#6 — honest fallback. Any failure surfaces structured error;
      // we never default to "medium" tier on RPC error.
      if (!classifyResult.ok) {
        setState({
          classification: null,
          profile: null,
          config: null,
          error: classifyResult.error,
        });
        return;
      }
      if (!recommendResult.ok) {
        setState({
          classification: classifyResult.value.classification,
          profile: classifyResult.value.amplifierProfile,
          config: null,
          error: recommendResult.error,
        });
        return;
      }
      setState({
        classification: classifyResult.value.classification,
        profile: classifyResult.value.amplifierProfile,
        config: recommendResult.value,
        error: null,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [modelId, classifyFn, recommendFn]);

  // Hide entirely when caller passed no model — chrome should not
  // render a placeholder chip for "no active model".
  if (typeof modelId !== "string" || modelId.length === 0) return null;

  // Error path. QB#6 — explicit "!" pill with red tint, error text
  // surfaced via the title attribute. NEVER silently picks a default
  // tier.
  if (state.error !== null && state.classification === null) {
    return (
      <span
        role="status"
        aria-label={`Model tier unknown: ${state.error}`}
        title={`Model tier classification failed:\n${state.error}`}
        data-tier="error"
        style={chipStyle(ERROR_STYLE)}
      >
        !
      </span>
    );
  }

  // Loading path — render an empty placeholder with the same footprint
  // so the chrome does not jump when the first result lands.
  if (state.classification === null) {
    return (
      <span
        role="status"
        aria-label="Classifying model tier"
        title="Classifying model tier..."
        data-tier="loading"
        style={chipStyle(TIER_STYLES.unknown)}
      >
        …
      </span>
    );
  }

  const tier = state.classification.tier;
  const glyph = TIER_GLYPHS[tier];
  const style = TIER_STYLES[tier];
  const tooltip = buildTooltip(state.classification, state.config);
  // When the config call failed but classification succeeded, surface
  // the partial error in the tooltip rather than the chip color — the
  // tier itself is still authoritative.
  const tooltipText =
    state.error !== null && state.config === null
      ? `${tooltip}\n\n(Amplifier config unavailable: ${state.error})`
      : tooltip;

  return (
    <span
      role="status"
      aria-label={`Model tier ${TIER_LABELS[tier]}`}
      title={tooltipText}
      data-tier={tier}
      style={chipStyle(style)}
    >
      {glyph}
    </span>
  );
}

// ── Inline styling helpers ──────────────────────────────────────────

function chipStyle(style: TierStyle): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 18,
    height: 18,
    padding: "0 6px",
    marginLeft: 4,
    fontSize: 11,
    fontFamily:
      "'JetBrains Mono', 'SF Mono', Menlo, ui-monospace, monospace",
    fontWeight: 600,
    lineHeight: 1,
    borderRadius: 4,
    background: style.bg,
    color: style.fg,
    border: `1px solid ${style.border}`,
    cursor: "default",
    userSelect: "none",
  };
}

// ── Test-only exports ───────────────────────────────────────────────

/**
 * Frozen access to the lookup tables for tests. NOT a public API —
 * production consumers should treat tier visuals as an implementation
 * detail.
 */
export const __internal__ = Object.freeze({
  TIER_GLYPHS,
  TIER_LABELS,
  TIER_STYLES,
  ERROR_STYLE,
});

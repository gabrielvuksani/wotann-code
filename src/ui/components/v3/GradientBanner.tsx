/**
 * GradientBanner — top row 1 of the v3 chrome contract.
 *
 * Renders the Aurora gradient strip + WOTANN identity + state-aware tagline
 * + right-edge legend. Anchored to column 0, never centered.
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
 * Right-edge legend (hides when width < 80):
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

const GRADIENT_TIER_AB = "█▇▆▅▄▃▂▁";
const GRADIENT_TIER_C = "########";
const GRADIENT_NO_COLOR = "####....";

export interface GradientBannerProps {
  readonly profile: CapabilityProfile;
  readonly state: BannerState;
  /** Test override for width path. */
  readonly columnsOverride?: number;
}

function isNoColor(): boolean {
  const v = process.env["NO_COLOR"];
  return v !== undefined && v !== "";
}

function gradientFor(profile: CapabilityProfile, noColor: boolean): string {
  if (noColor) return GRADIENT_NO_COLOR;
  if (profile.tier === "C") return GRADIENT_TIER_C;
  return GRADIENT_TIER_AB;
}

export function GradientBanner({
  profile,
  state,
  columnsOverride,
}: GradientBannerProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();
  const w = columnsOverride ?? columns;
  const noColor = isNoColor();
  const gradient = gradientFor(profile, noColor);
  const tagline = TAGLINE_FOR_STATE[state];
  const legend = LEGEND_FOR_STATE[state];
  const showLegend = w >= 80;

  return (
    <Box flexDirection="row" justifyContent="space-between" width="100%">
      <Box flexDirection="row">
        <Text color={noColor ? undefined : tone.primary}>{gradient}</Text>
        <Text>{"  "}</Text>
        <Text color={noColor ? undefined : tone.text} bold>
          WOTANN
        </Text>
        <Text>{"  "}</Text>
        <Text color={noColor ? undefined : tone.muted}>⌁ {tagline}</Text>
      </Box>
      {showLegend && (
        <Box>
          <Text color={noColor ? undefined : tone.muted}>{legend}</Text>
        </Box>
      )}
    </Box>
  );
}

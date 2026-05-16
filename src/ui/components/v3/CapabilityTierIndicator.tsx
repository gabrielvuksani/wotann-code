/**
 * CapabilityTierIndicator — a 1-character glyph that quietly reveals
 * which terminal-capability tier the v3 TUI selected.
 *
 * Why surface this at all: when v3 silently degrades on Tier C
 * (multiplexed, vscode, apple-terminal), an experienced user benefits
 * from being able to confirm at-a-glance that the terminal — not the
 * harness — is the reason gradient bars / kitty graphics / etc.
 * aren't appearing. The glyph is small enough to ignore and big
 * enough to spot.
 *
 * Render contract:
 *   - Always renders a single character (▲ / ■ / ▢) from the
 *     CapabilityProfile.tierGlyph slot.
 *   - On Tier C, falls back to ASCII letters (A/B/C) so the indicator
 *     itself is readable on terminals where the box-drawing glyph
 *     would render as missing.
 *   - Color tracks the tier — success for A, info for B, muted for C —
 *     so the indicator visually grades.
 *   - Optional `verbose` prop shows the tier letter alongside the
 *     glyph (e.g. `▲A`) for the `/status` overlay.
 */

import React from "react";
import { Text } from "ink";
import type { CapabilityProfile } from "../../capability-tier.js";
import { useThemeTone } from "../../theme/context.js";

export interface CapabilityTierIndicatorProps {
  readonly profile: CapabilityProfile;
  /** When true, renders `▲ Tier A`-style label instead of bare glyph. */
  readonly verbose?: boolean;
}

const TIER_C_FALLBACK_GLYPH: Readonly<Record<string, string>> = Object.freeze({
  A: "A",
  B: "B",
  C: "C",
});

export function CapabilityTierIndicator({
  profile,
  verbose = false,
}: CapabilityTierIndicatorProps): React.ReactElement {
  const { tone } = useThemeTone();
  // Tier C cannot reliably render the ▢ glyph in every legacy terminal
  // so we drop to ASCII letters on Tier C only — Tier A/B always get
  // the symbolic glyph from the profile.
  const glyph =
    profile.tier === "C" ? (TIER_C_FALLBACK_GLYPH[profile.tier] ?? "?") : profile.tierGlyph;
  const color = profile.tier === "A" ? tone.success : profile.tier === "B" ? tone.info : tone.muted;

  if (verbose) {
    return (
      <Text color={color}>
        {glyph} Tier {profile.tier}
      </Text>
    );
  }
  return <Text color={color}>{glyph}</Text>;
}

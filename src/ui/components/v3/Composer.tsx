/**
 * Composer — v3 evolution of the v2 ComposerFrame.
 *
 * Inherits the "ONE bordered surface per visible frame" rule from v2.
 * Adds three v3-specific behaviours:
 *
 *   1. **Adaptive border style per tier.** Tier A/B get the rounded
 *      box-drawing border (`╭...╯`); Tier C drops to a single-line
 *      border (`+...+`) so it never paints missing glyphs on legacy
 *      terminals that lack the rounded-corner codepoints. The decision
 *      flows through `borderStyleFor(tier, width)` so a wide Tier A
 *      gets `round` but a tight Tier A still drops to `single` (rounded
 *      corners look pinched at small widths).
 *
 *   2. **Width-aware horizontal rule.** The rule between status and
 *      input uses the tier-appropriate glyph (`─` on A/B, `-` on C)
 *      and resizes with `useTerminalWidth`. No manual columns prop.
 *
 *   3. **Streaming border flip.** When `isStreaming` is true the
 *      border colour flips to `tone.streamingBorder` (success
 *      family) — same convention as v2 so muscle memory carries.
 *
 * The status block and child block are the same as v2 — this is a
 * pure shell refactor, not a UX redesign at this layer.
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { borderStyleFor } from "../../capability-tier.js";
import { glyphsForTier, spacingForWidth } from "../../theme/tokens-v3.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";

export interface ComposerProps {
  /** Top-of-frame status content (typically a `<StatusBar />`). */
  readonly status: React.ReactNode;
  /** Input area — typically the legacy PromptInput. */
  readonly children: React.ReactNode;
  /** Streaming flag — flips border to success when true. */
  readonly isStreaming?: boolean;
  /** Capability profile — drives border style + glyph choice. */
  readonly profile: CapabilityProfile;
}

export function Composer({
  status,
  children,
  isStreaming = false,
  profile,
}: ComposerProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns, breakpoint } = useTerminalWidth();
  const glyphs = glyphsForTier(profile.tier);
  const spacing = spacingForWidth(breakpoint);
  const borderStyle = borderStyleFor(profile.tier, breakpoint);
  const borderColor = isStreaming ? tone.streamingBorder : tone.primary;

  // Inner width: subtract 2 for the left+right border chars and 2x
  // padding on each side. Clamp to a sane floor so a 20-col terminal
  // still gets a visible rule rather than a negative-length string.
  const innerWidth = Math.max(8, columns - 2 - spacing.composerPaddingX * 2);
  const ruleString = glyphs.ruleHorizontal.repeat(innerWidth);

  return (
    <Box
      borderStyle={borderStyle}
      borderColor={borderColor}
      paddingX={spacing.composerPaddingX}
      paddingY={0}
      flexDirection="column"
    >
      <Box width="100%">{status}</Box>
      {/* The single horizontal rule between status row and input. Drawn
          in `tone.gutter` so it reads as a hairline divider. Tier A/B
          uses ─, Tier C uses - so the legacy ASCII path stays clean. */}
      <Box>
        <Text color={tone.gutter}>{ruleString}</Text>
      </Box>
      <Box width="100%">{children}</Box>
    </Box>
  );
}

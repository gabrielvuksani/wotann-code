/**
 * ProviderStrip — inline provider chip row for the v3 ready state.
 *
 * Replaces the bulleted ✓/○ provider list from the legacy splash with a
 * single dense chip strip. Each chip = `<name> <filled|hollow circle>`.
 * Authenticated providers use text color + success-colored filled dot;
 * unauthenticated use muted text + border-colored hollow dot.
 *
 * Shown only in the idle/ready state — the moment the user sends a
 * message, the strip yields its row to the transcript.
 */

import React from "react";
import { Box, Text } from "ink";
import type { ProviderStatus } from "../../../core/types.js";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";

export interface ProviderStripProps {
  readonly providers: readonly ProviderStatus[];
  readonly profile: CapabilityProfile;
}

function isNoColor(): boolean {
  const v = process.env["NO_COLOR"];
  return v !== undefined && v !== "";
}

function dotGlyph(tier: CapabilityProfile["tier"], filled: boolean): string {
  if (tier === "C") return filled ? "*" : "o";
  return filled ? "●" : "○";
}

export function ProviderStrip({ providers, profile }: ProviderStripProps): React.ReactElement {
  const { tone } = useThemeTone();
  const noColor = isNoColor();

  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Box flexDirection="row">
        <Text color={noColor ? undefined : tone.muted}>providers </Text>
        {providers.map((p, idx) => (
          <Box key={p.provider} marginRight={3}>
            <Text color={noColor ? undefined : p.available ? tone.text : tone.muted}>
              {p.provider}{" "}
            </Text>
            <Text
              color={noColor ? undefined : p.available ? tone.success : tone.border}
              bold={p.available}
            >
              {dotGlyph(profile.tier, p.available)}
            </Text>
            {idx === providers.length - 1 ? null : null}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

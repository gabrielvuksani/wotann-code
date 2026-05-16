/**
 * Splash — v3 chrome-contract boot state.
 *
 * Per the 2026-05-16 redesign: the gigantic ASCII WOTANN wordmark and
 * the centered tagline are GONE. Splash is now strictly the boot
 * moment — gradient strip + "initializing…" line — and fades away as
 * soon as the runtime is ready. In the steady-state TUI, `AppV3`
 * composes `GradientBanner` + `ModeCycle` + `ProviderStrip` directly;
 * Splash is no longer the ready-state UX.
 *
 * The component is kept exported (and snapshot tests still mount it)
 * so external consumers and the legacy bootstrap can render a "wait,
 * we're starting" frame. The render is small and left-justified —
 * matches the chrome contract.
 *
 * Backward-compat props: `version`, `providerReady`, `providerTotal`
 * are accepted so the existing call-sites and tests still type-check.
 * `providerReady`/`providerTotal` are shown as a quiet subtitle.
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";

export interface SplashProps {
  readonly version: string;
  readonly providerReady: number;
  readonly providerTotal: number;
  readonly profile: CapabilityProfile;
}

const GRADIENT_TIER_AB = "█▇▆▅▄▃▂▁";
const GRADIENT_TIER_C = "########";
const GRADIENT_NO_COLOR = "####....";

function isNoColor(): boolean {
  const v = process.env["NO_COLOR"];
  return v !== undefined && v !== "";
}

function gradientFor(profile: CapabilityProfile, noColor: boolean): string {
  if (noColor) return GRADIENT_NO_COLOR;
  if (profile.tier === "C") return GRADIENT_TIER_C;
  return GRADIENT_TIER_AB;
}

export function Splash({
  version,
  providerReady,
  providerTotal,
  profile,
}: SplashProps): React.ReactElement {
  const { tone } = useThemeTone();
  const noColor = isNoColor();
  const gradient = gradientFor(profile, noColor);

  return (
    <Box flexDirection="column" paddingX={0}>
      <Box flexDirection="row">
        <Text color={noColor ? undefined : tone.primary}>{gradient}</Text>
        <Text>{"  "}</Text>
        <Text color={noColor ? undefined : tone.text} bold>
          WOTANN
        </Text>
      </Box>
      <Box paddingLeft={10}>
        <Text color={noColor ? undefined : tone.muted}>
          initializing… v{version} · {providerReady}/{providerTotal} providers
        </Text>
      </Box>
    </Box>
  );
}

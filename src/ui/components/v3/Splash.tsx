/**
 * Splash — tier-aware hero band for the v3 TUI's idle state.
 *
 * Three rendering paths:
 *
 *   Tier A (modern, true-color, kitty-class):
 *     - Two-shade ANSI 256-color embossed wordmark (carried over from
 *       the v2 HeroSplash pattern, validated against opencode).
 *     - Three-rune tagline with brand `tone.rune` highlight.
 *     - Full provider count + version line.
 *
 *   Tier B (modern conservative — iTerm2, Windows Terminal, etc.):
 *     - Same embossed wordmark — the ANSI 256-color codes are
 *       universally supported on Tier B terminals.
 *     - Same tagline, same provider line.
 *     - Only difference vs A: no kitty graphics fallback hooks
 *       (Splash doesn't need them today; reserved for future).
 *
 *   Tier C (legacy / multiplexed / VS Code / unknown):
 *     - ASCII-only fallback wordmark using simple `WOTANN` block
 *       letters without 256-color emboss — multiplexers strip the
 *       background sequences and the bevel turns into garbage.
 *     - Plain tagline with parenthesised rune transliterations
 *       (`Ask · Relay · Autopilot`) so the runes don't dominate
 *       when they can't be styled.
 *     - Same provider line.
 *
 * Width handling:
 *   - When the terminal is narrower than the wordmark (≤50 cols), we
 *     drop to a single-line `W O T A N N` ornament. Below 30 cols
 *     we drop the wordmark entirely and keep only the tagline so the
 *     splash never wraps.
 *
 * Never animates after first paint. Pure composition.
 */

import React from "react";
import { Box, Text } from "ink";
import { rune } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";

export interface SplashProps {
  readonly version: string;
  readonly providerReady: number;
  readonly providerTotal: number;
  readonly profile: CapabilityProfile;
}

const WORDMARK_ROWS_TIER_AB: readonly string[] = [
  "██████  ██████  ████████  █████  ███   ██ ███   ██",
  "██   ██ ██   ██    ██    ██   ██ ████  ██ ████  ██",
  "██████  ██████     ██    ███████ ██ ██ ██ ██ ██ ██",
  "██  ██  ██   ██    ██    ██   ██ ██  ████ ██  ████",
  "██  ██  ██   ██    ██    ██   ██ ██   ███ ██   ███",
];

const WORDMARK_ROWS_TIER_C: readonly string[] = [
  "##  ##  ####    ####  ###  ###  ## ##  ##",
  "## ###  ## ##    ##   ## ##  ## ###    ##",
  "##   ## ####     ##   #####   ####     ##",
];

const COMPACT_WORDMARK = "W O T A N N";

const SHADOW_LEFT = "\x1b[48;5;235m";
const SHADOW_RIGHT = "\x1b[48;5;238m";
const RESET = "\x1b[0m";

function embossRow(row: string): string {
  const half = Math.floor(row.length / 2);
  const left = row.slice(0, half);
  const right = row.slice(half);
  return `${SHADOW_LEFT}${left}${RESET}${SHADOW_RIGHT}${right}${RESET}`;
}

function centerPad(visibleWidth: number, target: number): string {
  if (target <= visibleWidth) return "";
  return " ".repeat(Math.floor((target - visibleWidth) / 2));
}

const WORDMARK_AB_WIDTH = WORDMARK_ROWS_TIER_AB[0]?.length ?? 51;
const WORDMARK_C_WIDTH = WORDMARK_ROWS_TIER_C[0]?.length ?? 42;

export function Splash({
  version,
  providerReady,
  providerTotal,
  profile,
}: SplashProps): React.ReactElement {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();

  // Tier C uses the spelled-out tagline so the runes (which need a
  // Unicode font block 16A0-16FF) don't render as missing-glyph boxes
  // on legacy multiplexed terminals.
  const tagline =
    profile.tier === "C"
      ? "Ask · Relay · Autopilot"
      : `${rune.ask} Ask · ${rune.relay} Relay · ${rune.autopilot} Autopilot`;
  const provText = `v${version} · ${providerReady}/${providerTotal} providers`;

  // Width selection — three modes:
  //   - Full wordmark (Tier A/B at ≥56 cols, Tier C at ≥46 cols).
  //   - Compact wordmark (24-55 cols, all tiers).
  //   - Tagline only (<24 cols).
  const useFullWordmark =
    (profile.tier !== "C" && columns >= WORDMARK_AB_WIDTH + 4) ||
    (profile.tier === "C" && columns >= WORDMARK_C_WIDTH + 4);
  const useCompactWordmark = !useFullWordmark && columns >= 24;
  const skipWordmark = !useFullWordmark && !useCompactWordmark;

  const wordmarkRows = profile.tier === "C" ? WORDMARK_ROWS_TIER_C : WORDMARK_ROWS_TIER_AB;
  const wordmarkVisibleWidth = profile.tier === "C" ? WORDMARK_C_WIDTH : WORDMARK_AB_WIDTH;

  return (
    <Box flexDirection="column" paddingY={1} paddingX={2}>
      {useFullWordmark && (
        <Box flexDirection="column">
          {wordmarkRows.map((row, i) => {
            // Tier A/B uses the embossed background-shadow rendering.
            // Tier C uses flat text — bg ANSI escapes survive into the
            // pane scrollback of multiplexers as visible escape garbage.
            if (profile.tier === "C") {
              return (
                <Text key={`wordmark-c-${i}`} color={tone.primary} bold>
                  {row}
                </Text>
              );
            }
            return <Text key={`wordmark-ab-${i}`}>{embossRow(row)}</Text>;
          })}
        </Box>
      )}
      {useCompactWordmark && (
        <Box>
          <Text color={tone.primary} bold>
            {COMPACT_WORDMARK}
          </Text>
        </Box>
      )}

      <Box flexDirection="column" marginTop={skipWordmark ? 0 : 1}>
        <Text color={tone.rune} bold>
          {useFullWordmark ? centerPad(tagline.length, wordmarkVisibleWidth) : ""}
          {tagline}
        </Text>
        <Text color={tone.muted}>
          {useFullWordmark ? centerPad(provText.length, wordmarkVisibleWidth) : ""}
          {provText}
        </Text>
      </Box>
    </Box>
  );
}

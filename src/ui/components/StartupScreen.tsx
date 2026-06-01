/**
 * Startup screen: gradient ASCII logo, version, detected providers.
 * Shown when `wotann` launches — the first thing the user sees.
 *
 * V9 design polish:
 *   - Gradient logo retained, but trailing rune line + tagline added
 *     so the brand voice ("Norse all-father of wisdom") shows up
 *     immediately.
 *   - Provider list rendered with StatusBadge so the green/idle
 *     conventions match the rest of the TUI.
 *   - Welcome card pulled into a framed Card so it visually
 *     differentiates from the status list.
 *   - All colors now flow through the design tokens (cyan signature
 *     stays the brand). Light/sepia themes inherit automatically.
 */

import React from "react";
import { Box, Text } from "ink";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProviderStatus } from "../../core/types.js";
import type { Palette } from "../themes.js";
import { STARTUP_GRADIENT, PALETTES } from "../themes.js";
import { buildTone, rune as runes, glyph } from "../theme/tokens.js";
import { Card, Notification, StatusBadge } from "./primitives/index.js";

const LOGO_LINES = [
  " __        _____  _____  _    _   _ _   _ ",
  " \\ \\      / / _ \\|_   _|/ \\  | \\ | | \\ | |",
  "  \\ \\ /\\ / / | | | | | / _ \\ |  \\| |  \\| |",
  "   \\ V  V /| |_| | | |/ ___ \\| |\\  | |\\  |",
  "    \\_/\\_/  \\___/  |_/_/   \\_\\_| \\_|_| \\_|",
];

/** Palette-backed logo gradient — replaces legacy purple stand-ins. */
const GRADIENT_COLORS = STARTUP_GRADIENT;

/**
 * Decorative runic flourish printed below the logo. The three signature
 * runes spell out the WOTANN command modes: Ask, Relay, Autopilot.
 */
const RUNIC_TAGLINE = `${runes.ask}  ${runes.relay}  ${runes.autopilot}`;

interface StartupScreenProps {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  /**
   * Active palette — wired from App so Ctrl+Y theme cycling flows through
   * to the splash screen. Falls back to the dark canonical palette when
   * unset (preserves the legacy standalone render path).
   */
  readonly palette?: Palette;
}

export function StartupScreen({
  version,
  providers,
  palette,
}: StartupScreenProps): React.ReactElement {
  const tone = buildTone(palette ?? PALETTES.dark);
  const activeProviders = providers.filter((p) => p.available);
  const inactiveProviders = providers.filter((p) => !p.available);
  const hasWorkspace = existsSync(join(process.cwd(), ".wotann"));

  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      {/* Hero band: logo with extra vertical breathing room. Premium
          terminal apps front-load brand presence with negative space —
          padding the gradient logo from the chat below makes the splash
          feel intentional rather than cramped. */}
      <Box flexDirection="column" marginBottom={1}>
        {LOGO_LINES.map((line, i) => (
          <Text key={`logo-${i}`} color={GRADIENT_COLORS[i % GRADIENT_COLORS.length]}>
            {line}
          </Text>
        ))}
      </Box>

      {/* Runic tagline + version meta — separated from logo by a blank
          line above (marginBottom on the logo block) so the eye reads
          them as two distinct hero rows, not one cramped block. */}
      <Box justifyContent="space-between" marginBottom={1}>
        <Box gap={2}>
          <Text color={tone.rune} bold>
            {RUNIC_TAGLINE}
          </Text>
          <Text color={tone.muted}>Ask · Relay · Autopilot</Text>
        </Box>
        <Box gap={1}>
          <Text color={tone.muted}>Unified Agent Harness</Text>
          <Text color={tone.primary} bold>
            v{version}
          </Text>
        </Box>
      </Box>

      {/* Subtle separator — a single dim border-character row before
          the providers section so the brand band feels capped. */}
      <Box marginBottom={1}>
        <Text color={tone.border} dimColor>
          {DIVIDER}
        </Text>
      </Box>

      {/* Provider status — keeps the existing badge convention but with
          a tighter "Ready" vs "Idle" header that reads as confidence
          instead of a bare list label. */}
      <Box flexDirection="column" marginBottom={1}>
        <Box gap={1}>
          <Text color={tone.text} bold>
            {activeProviders.length > 0 ? "Ready" : "Setup"}
          </Text>
          <Text color={tone.muted}>
            {glyph.bullet}{" "}
            {activeProviders.length > 0
              ? `${activeProviders.length} provider${activeProviders.length > 1 ? "s" : ""} authenticated`
              : "no providers yet"}
          </Text>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {activeProviders.map((p) => (
            <Box key={`${p.provider}-${p.authMethod}`} gap={1}>
              <StatusBadge tone={tone} variant="ok" />
              <Text color={tone.text}>{p.label}</Text>
              <Text color={tone.muted}>({p.billing})</Text>
              <Text color={tone.muted} dimColor>
                {glyph.bullet} {p.models.slice(0, 3).join(", ")}
              </Text>
            </Box>
          ))}
          {inactiveProviders.length > 0 && (
            <Box gap={1}>
              <StatusBadge tone={tone} variant="idle" />
              <Text color={tone.muted} dimColor>
                {inactiveProviders.length} provider{inactiveProviders.length > 1 ? "s" : ""} not
                configured (run `wotann login &lt;name&gt;`)
              </Text>
            </Box>
          )}
        </Box>
      </Box>

      {activeProviders.length === 0 && (
        <Box marginTop={1}>
          <Notification
            tone={tone}
            kind="warning"
            title="No providers detected"
            body="Run `wotann init` to configure one — free-tier setup takes <90s."
          />
        </Box>
      )}

      {!hasWorkspace && (
        <Box marginTop={1}>
          <Card tone={tone} title="Welcome to WOTANN" rune={runes.ask} accent="primary">
            <Box flexDirection="column" gap={1}>
              <Text color={tone.muted}>First time? Try one of these:</Text>
              <Box gap={1}>
                <Text color={tone.primary} bold>
                  wotann init
                </Text>
                <Text color={tone.muted}>Set up workspace + providers</Text>
              </Box>
              <Box gap={1}>
                <Text color={tone.primary} bold>
                  wotann init --free
                </Text>
                <Text color={tone.muted}>Legacy alias: configure authenticated remote providers</Text>
              </Box>
              <Box gap={1}>
                <Text color={tone.primary} bold>
                  /help
                </Text>
                <Text color={tone.muted}>List all slash commands</Text>
              </Box>
            </Box>
          </Card>
        </Box>
      )}

      {/* Footer cue — premium feel calls for a soft "what now" hint
          rather than a blank gap. Picks up the same border tone used
          by the divider so the bottom feels capped, not cut off. */}
      {hasWorkspace && activeProviders.length > 0 && (
        <Box marginTop={1} flexDirection="column" gap={0}>
          <Text color={tone.border} dimColor>
            {DIVIDER}
          </Text>
          <Box marginTop={1} gap={1}>
            <Text color={tone.muted} dimColor>
              Type a message to begin
            </Text>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted} dimColor>
              {`/ for commands`}
            </Text>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted} dimColor>
              Tab cycles panels
            </Text>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted} dimColor>
              Ctrl+T thinking depth
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}

/**
 * Soft horizontal divider — uses the box-drawing light horizontal so
 * it reads as a hairline rather than a heavy bar. Width 60 keeps it
 * from spanning the full screen on wide terminals (deliberately
 * shorter than content to feel inset).
 */
const DIVIDER = "─".repeat(60);

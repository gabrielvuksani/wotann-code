/**
 * HeroSplash — embossed WOTANN wordmark for the v2 idle splash.
 *
 * Design lineage (see `docs/audit-2026-05-15/tui-revamp-design.md` §2.1):
 *   opencode's hero band uses two ANSI 256-color background shades —
 *   one dark (`48;5;235`) plus one slightly lighter (`48;5;238`) — to
 *   give block-glyph letters a beveled, embossed look without leaning
 *   on a true gradient. The technique buys *depth* in a flat terminal
 *   grid that the legacy `StartupScreen` couldn't deliver with foreground
 *   gradients alone.
 *
 * Implementation notes:
 *   - Every glyph is hand-rolled from `█▀▄` half-block characters so
 *     the wordmark renders cleanly on monospaced terminals. No font
 *     dependency. No emoji.
 *   - The two-shadow effect is wrapped with `\x1b[…m` escapes inside
 *     `<Text>`. Ink passes ANSI strings through verbatim (it doesn't
 *     parse colors inside text content) which is exactly what we want.
 *   - We render `<chalk>`-free ANSI directly because Ink's color prop
 *     doesn't accept compound foreground + background ANSI. Hand-rolled
 *     escapes give us the precision we need for the bevel.
 *   - **The splash never animates after first paint** (hard rule §4.5).
 *     No timers, no useEffect — pure static composition.
 *
 * Render shape (centered in the available width — Ink's `alignItems`
 * isn't reliable across versions, so we center by injecting padding
 * spaces into each line):
 *
 *     ██████  ██████  ████████  █████  ███   ██ ███   ██
 *     ██   ██ ██   ██    ██    ██   ██ ████  ██ ████  ██
 *     ██████  ██████     ██    ███████ ██ ██ ██ ██ ██ ██
 *     ██  ██  ██   ██    ██    ██   ██ ██  ████ ██  ████
 *     ██  ██  ██   ██    ██    ██   ██ ██   ███ ██   ███
 *
 *                ᚠ Ask · ᚱ Relay · ᛉ Autopilot
 *                  v{version} · {N}/{M} providers
 */

import React from "react";
import { Box, Text } from "ink";
import { rune } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

export interface HeroSplashProps {
  /** Build version — rendered below the tagline. */
  readonly version: string;
  /** Total providers known to the runtime (e.g. 7). */
  readonly providerTotal: number;
  /** Authenticated / ready providers (e.g. 5). */
  readonly providerReady: number;
}

/**
 * The five glyph rows that paint a beveled WOTANN wordmark. Each entry
 * is one full screen-row; the row index reads top-to-bottom so we can
 * fold them into a `<Text>` per row without re-aligning at runtime.
 *
 * Width: 51 columns of `█/space` characters. Anything wider than that
 * fits in a 60-col terminal with a 4-col left/right margin to spare.
 */
const WORDMARK_ROWS: readonly string[] = [
  "██████  ██████  ████████  █████  ███   ██ ███   ██",
  "██   ██ ██   ██    ██    ██   ██ ████  ██ ████  ██",
  "██████  ██████     ██    ███████ ██ ██ ██ ██ ██ ██",
  "██  ██  ██   ██    ██    ██   ██ ██  ████ ██  ████",
  "██  ██  ██   ██    ██    ██   ██ ██   ███ ██   ███",
];

/**
 * ANSI 256-color escape pair for the two-shadow emboss. Picking 235
 * + 238 mirrors opencode's choice — both are dark grays close enough
 * to read as the *same* shadow at a glance, but distinct enough that
 * the eye picks up the bevel rather than perceiving a flat dark band.
 *
 * `SHADOW_LEFT` paints the leading half of each glyph row and
 * `SHADOW_RIGHT` paints the trailing half so the wordmark visually
 * leans-into the right side of the screen like a chiseled inscription.
 */
const SHADOW_LEFT = "\x1b[48;5;235m";
const SHADOW_RIGHT = "\x1b[48;5;238m";
const RESET = "\x1b[0m";

/**
 * Compose one wordmark row with a two-tone background. The block
 * characters themselves stay literal — the background escapes wrap each
 * cell so the bevel reads as a property of the cell, not the glyph.
 */
function embossRow(row: string): string {
  const half = Math.floor(row.length / 2);
  const left = row.slice(0, half);
  const right = row.slice(half);
  return `${SHADOW_LEFT}${left}${RESET}${SHADOW_RIGHT}${right}${RESET}`;
}

/**
 * Centered padding for the wordmark + tagline. Because the embossed
 * row contains ANSI escapes that don't count toward the visible width,
 * we use the raw row length (51) as the visible footprint for
 * centering math. This stays correct regardless of how many escape
 * bytes the row carries.
 */
function centerPad(visibleWidth: number, target: number): string {
  if (target <= visibleWidth) return "";
  return " ".repeat(Math.floor((target - visibleWidth) / 2));
}

const WORDMARK_VISIBLE_WIDTH = WORDMARK_ROWS[0]?.length ?? 51;

export function HeroSplash({
  version,
  providerTotal,
  providerReady,
}: HeroSplashProps): React.ReactElement {
  const { tone } = useThemeTone();
  // Tagline + version are rendered without ANSI emboss — only the
  // wordmark needs the background-block treatment. The tagline carries
  // brand color via `tone.rune`, which is amber/gold/white per palette.
  const tagline = `${rune.ask} Ask · ${rune.relay} Relay · ${rune.autopilot} Autopilot`;
  const provText = `v${version} · ${providerReady}/${providerTotal} providers`;
  // Visible widths — we use them only for the centering pad below the
  // wordmark; Ink will handle the actual text rendering.
  const taglineWidth = tagline.length;
  const provTextWidth = provText.length;

  return (
    <Box flexDirection="column" paddingY={1} paddingX={2}>
      {/* Wordmark — ANSI-emboss rendered inside <Text>. Ink relays
          the raw bytes to stdout untouched (verified across ink 3 + 4). */}
      <Box flexDirection="column">
        {WORDMARK_ROWS.map((row, i) => (
          <Text key={`wordmark-${i}`}>{embossRow(row)}</Text>
        ))}
      </Box>

      {/* Tagline + provider summary. We pad with spaces rather than
          using `justifyContent="center"` because the wordmark above
          establishes the visual baseline; matching that baseline keeps
          the lines aligned in the user's eye. */}
      <Box flexDirection="column" marginTop={1}>
        <Text color={tone.rune} bold>
          {centerPad(taglineWidth, WORDMARK_VISIBLE_WIDTH)}
          {tagline}
        </Text>
        <Text color={tone.muted}>
          {centerPad(provTextWidth, WORDMARK_VISIBLE_WIDTH)}
          {provText}
        </Text>
      </Box>
    </Box>
  );
}

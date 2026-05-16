/**
 * Capability tier classifier — v3 TUI foundation.
 *
 * The v2 redesign (composer-frame, Proposal C) made the TUI consistent
 * but treated all terminals as broadly equal. The v3 redesign is built
 * around the realisation that there are really only THREE meaningful
 * terminal classes for an agent harness in 2026:
 *
 *   TIER A — Modern, kitty-class. Full kitty keyboard protocol
 *            (CSI-u), true color, sixel/kitty graphics, OSC 133 prompt
 *            marking. We can render inline images, capture every
 *            modifier on every key, and assume Unicode renders cleanly.
 *
 *   TIER B — Standard, modern-but-conservative. True color and OSC 133
 *            work; kitty keyboard does NOT (the terminal either ignores
 *            the negotiation or leaks the escape into the buffer);
 *            inline image protocols are off the table. iTerm2, Windows
 *            Terminal, GNOME Terminal, Konsole live here.
 *
 *   TIER C — Legacy, multiplexed, or screen-reader-aware. Conservative
 *            on EVERY axis: no kitty keyboard, often no true color, OSC
 *            133 strips silently. Includes Apple Terminal, VS Code's
 *            integrated terminal, conhost (legacy Windows console), and
 *            ANY multiplexer wrapping (tmux/zellij/screen) regardless
 *            of the inner emulator.
 *
 * This tiering is the SINGLE knob that v3 components branch on. A
 * `CapabilityTier` plus the existing `TerminalProfile` from
 * `terminal-setup.ts` is enough to pick:
 *   - Whether to mount kitty graphics widgets (Tier A only).
 *   - Whether the splash uses ANSI emboss or ASCII fallback (Tier
 *     A/B = emboss; Tier C = ASCII).
 *   - Whether to negotiate kitty keyboard at startup (Tier A only).
 *   - Whether to render gradient color bars vs flat single-color bars.
 *   - Whether to use rounded borders or single-line borders.
 *
 * No emoji. Pure function. Env-driven.
 */

import type { TerminalKind, TerminalProfile } from "./terminal-setup.js";
import { detectTerminalKind, recommendedProfile } from "./terminal-setup.js";

// ── Tier model ───────────────────────────────────────────────────────

/**
 * Three-tier classification. The letters are opaque labels — they do
 * NOT imply quality ranking, only a feature-presence ladder. A TIER A
 * terminal can do what a TIER C terminal can do; the reverse is not
 * always true.
 */
export type CapabilityTier = "A" | "B" | "C";

export interface CapabilityProfile {
  /** Coarse tier — drives most v3 branching. */
  readonly tier: CapabilityTier;
  /** The underlying TerminalKind from terminal-setup.ts. */
  readonly kind: TerminalKind;
  /** Convenience flags lifted from the underlying profile. */
  readonly trueColor: boolean;
  readonly kittyKeyboard: boolean;
  readonly osc133: boolean;
  readonly kittyGraphics: boolean;
  readonly altScreen: boolean;
  /**
   * Whether we should attempt sixel rendering. Currently only Tier A
   * + (kitty | wezterm | mlterm) — but a separate flag because sixel
   * has its own degradation story even within Tier A.
   */
  readonly sixel: boolean;
  /**
   * Whether we are running inside a multiplexer (tmux / zellij /
   * screen). Multiplexers force Tier C regardless of the inner
   * terminal because pane scrollback gets clobbered by alt-screen
   * swaps and OSC 133 sequences are stripped.
   */
  readonly multiplexed: boolean;
  /**
   * Human-readable single-character glyph for the capability tier.
   * Rendered in the v3 status footer so an experienced user can see
   * at a glance which tier they're on. `▲` (Tier A), `■` (Tier B),
   * `▢` (Tier C — hollow indicates the conservative path).
   */
  readonly tierGlyph: string;
}

// ── Tier classification ───────────────────────────────────────────────

/**
 * Multiplexers always force Tier C. Even if a tmux user is on a kitty
 * inner terminal, tmux strips kitty graphics and the alt-screen swap
 * destroys pane scrollback. We honour the user's environment choice
 * (they chose tmux) and degrade accordingly.
 */
const MULTIPLEXER_KINDS: ReadonlySet<TerminalKind> = new Set<TerminalKind>([
  "tmux",
  "zellij",
  "screen",
]);

/**
 * Tier A — modern, kitty-class. These have first-class support for
 * the kitty keyboard protocol and (in most cases) inline graphics.
 */
const TIER_A_KINDS: ReadonlySet<TerminalKind> = new Set<TerminalKind>([
  "kitty",
  "wezterm",
  "ghostty",
  "alacritty",
]);

/**
 * Tier B — modern but conservative. True color works; kitty keyboard
 * does not. iTerm2 has its own CSI-u variant that's not the kitty
 * protocol; treating it as Tier B keeps us off that quirk.
 */
const TIER_B_KINDS: ReadonlySet<TerminalKind> = new Set<TerminalKind>([
  "iterm2",
  "windows-terminal",
  "gnome-terminal",
  "konsole",
]);

/**
 * Tier C — legacy, multiplexed, screen-reader-aware. Everything that
 * isn't Tier A or B falls here, including the explicit `unknown`
 * fallback. Conservative on every axis.
 */
const TIER_C_KINDS: ReadonlySet<TerminalKind> = new Set<TerminalKind>([
  "vscode",
  "apple-terminal",
  "tmux",
  "zellij",
  "screen",
  "unknown",
]);

/**
 * Pure classifier — env in, tier out. Multiplexers ALWAYS win over the
 * inner terminal because their behaviour overrides whatever the
 * underlying emulator could do.
 */
export function classifyTier(kind: TerminalKind): CapabilityTier {
  if (MULTIPLEXER_KINDS.has(kind)) return "C";
  if (TIER_A_KINDS.has(kind)) return "A";
  if (TIER_B_KINDS.has(kind)) return "B";
  if (TIER_C_KINDS.has(kind)) return "C";
  // Belt and suspenders — never return undefined.
  return "C";
}

/**
 * Subset of Tier A terminals that actually render sixel today. Kitty
 * uses its own graphics protocol (more capable than sixel); WezTerm
 * supports both. Ghostty + alacritty do NOT render sixel as of 2026-05.
 */
const SIXEL_KINDS: ReadonlySet<TerminalKind> = new Set<TerminalKind>(["kitty", "wezterm"]);

function tierGlyphFor(tier: CapabilityTier): string {
  switch (tier) {
    case "A":
      return "▲";
    case "B":
      return "■";
    case "C":
      return "▢";
  }
}

/**
 * Build a full CapabilityProfile from the environment. Composes
 * `detectTerminalKind` + `recommendedProfile` (from terminal-setup.ts)
 * and adds the tier classification + sixel flag on top. Pure: takes an
 * optional `env` so tests can drive deterministic outcomes.
 */
export function detectCapabilityProfile(env: NodeJS.ProcessEnv = process.env): CapabilityProfile {
  const kind = detectTerminalKind(env);
  const profile = recommendedProfile(kind, env);
  const tier = classifyTier(kind);
  const multiplexed = MULTIPLEXER_KINDS.has(kind);
  const sixel = SIXEL_KINDS.has(kind) && !multiplexed && tier === "A";
  return {
    tier,
    kind,
    trueColor: profile.trueColor,
    kittyKeyboard: profile.kittyKeyboard,
    osc133: profile.osc133,
    kittyGraphics: profile.kittyGraphics,
    altScreen: profile.altScreen,
    sixel,
    multiplexed,
    tierGlyph: tierGlyphFor(tier),
  };
}

/**
 * Build a CapabilityProfile from a known TerminalProfile (e.g. one
 * loaded from `~/.wotann/terminal-config.json`). Used when the user
 * has persisted their preferred profile and we want to apply v3
 * tiering on top of that persisted choice without re-detecting from
 * env (which may have drifted between sessions, e.g. tmux nested).
 */
export function tierFromProfile(profile: TerminalProfile): CapabilityProfile {
  const tier = classifyTier(profile.kind);
  const multiplexed = MULTIPLEXER_KINDS.has(profile.kind);
  const sixel = SIXEL_KINDS.has(profile.kind) && !multiplexed && tier === "A";
  return {
    tier,
    kind: profile.kind,
    trueColor: profile.trueColor,
    kittyKeyboard: profile.kittyKeyboard,
    osc133: profile.osc133,
    kittyGraphics: profile.kittyGraphics,
    altScreen: profile.altScreen,
    sixel,
    multiplexed,
    tierGlyph: tierGlyphFor(tier),
  };
}

// ── Width breakpoints ────────────────────────────────────────────────

/**
 * Four-tier width breakpoint ladder. The widths are inclusive lower
 * bounds; a 120-col terminal is `wide`, a 119-col terminal is
 * `standard`, etc. Tests pin to the boundary widths to guard against
 * off-by-one drift.
 */
export type WidthBreakpoint = "wide" | "standard" | "narrow" | "tight";

export const WIDTH_BREAKPOINTS: ReadonlyArray<readonly [WidthBreakpoint, number]> = [
  ["wide", 120],
  ["standard", 80],
  ["narrow", 60],
  ["tight", 0],
] as const;

export function classifyWidth(columns: number): WidthBreakpoint {
  if (columns >= 120) return "wide";
  if (columns >= 80) return "standard";
  if (columns >= 60) return "narrow";
  return "tight";
}

/**
 * Map a tier+breakpoint pair to the recommended border style for v3.
 * Tier A on wide terminals gets the full rounded ornament; Tier C on
 * tight terminals gets a flat single-line border that won't render as
 * a missing-glyph box on a screen reader.
 */
export function borderStyleFor(tier: CapabilityTier, width: WidthBreakpoint): "round" | "single" {
  if (tier === "C") return "single";
  if (width === "tight") return "single";
  return "round";
}

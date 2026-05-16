/**
 * v3 design tokens — additive to `tokens.ts`.
 *
 * The v2 redesign codified `tone`, `glyph`, `rune`, `space`, `border`
 * tokens that v3 still uses as the base layer. v3 adds three new
 * concepts on top:
 *
 *   1. **Tier-aware glyph selection.** Tier A terminals get the rich
 *      Unicode set (▎ ▼ ▲ ╭ ╰ ─); Tier C terminals get an ASCII
 *      compatibility set (| > < + - + + -) so screen readers and
 *      legacy multiplexed consoles render cleanly.
 *
 *   2. **OS-aware modifier-key tokens.** macOS users expect `⌘` for
 *      Cmd; Linux/Windows users expect `Ctrl`/`Alt`. The v2 footer
 *      hardcoded `Ctrl+P` which reads as a typo to a Mac user. v3
 *      tokens carry per-OS strings.
 *
 *   3. **Width-aware spacing rhythm.** The v2 `space` tokens were
 *      constant. v3 scales them with the width breakpoint so a
 *      tight 50-col terminal doesn't blow the layout out with
 *      gratuitous margins.
 *
 * Why a separate file and not extension of tokens.ts: the file
 * ownership table for the v3 rebuild forbids edits to tokens.ts. This
 * file is the additive surface. All v3 components import from BOTH
 * `tokens.ts` (for tone/rune/space) AND `tokens-v3.ts` (for the new
 * tier/OS aware tokens). When v3 becomes the default in a future
 * release, the two files will be merged.
 */

import type { CapabilityTier, WidthBreakpoint } from "../capability-tier.js";

// ── Tier-aware glyph sets ────────────────────────────────────────────

/**
 * Per-tier glyph bundle. Tier A gets the v2 unicode set verbatim;
 * Tier C gets a deliberately conservative ASCII fallback so the
 * layout never depends on a glyph the terminal can't render.
 *
 * Tier B uses the Tier A bundle since modern conservative terminals
 * (iTerm2, Windows Terminal, etc.) all render the box-drawing set
 * cleanly — the degradation only happens at Tier C.
 */
export interface TierGlyphSet {
  readonly gutterAccent: string;
  readonly ruleHorizontal: string;
  readonly pointer: string;
  readonly bullet: string;
  readonly arrowRight: string;
  readonly arrowLeft: string;
  readonly arrowUp: string;
  readonly arrowDown: string;
  readonly separator: string;
  readonly statusActive: string;
  readonly statusIdle: string;
  readonly statusOk: string;
  readonly statusFail: string;
  readonly progressFill: string;
  readonly progressEmpty: string;
}

const TIER_A_GLYPHS: TierGlyphSet = Object.freeze({
  gutterAccent: "▎",
  ruleHorizontal: "─",
  pointer: "▸",
  bullet: "·",
  arrowRight: "→",
  arrowLeft: "←",
  arrowUp: "↑",
  arrowDown: "↓",
  separator: "│",
  statusActive: "●",
  statusIdle: "○",
  statusOk: "✓",
  statusFail: "✗",
  progressFill: "█",
  progressEmpty: "░",
});

const TIER_B_GLYPHS: TierGlyphSet = TIER_A_GLYPHS;

/**
 * Tier C glyphs — ASCII-safe fallbacks. Important: `gutterAccent`
 * becomes `|` (single pipe) not `█` (full block) because some legacy
 * monospaced fonts paint the full block as a hollow rectangle which
 * looks broken. The pipe is universal.
 */
const TIER_C_GLYPHS: TierGlyphSet = Object.freeze({
  gutterAccent: "|",
  ruleHorizontal: "-",
  pointer: ">",
  bullet: "*",
  arrowRight: "->",
  arrowLeft: "<-",
  arrowUp: "^",
  arrowDown: "v",
  separator: "|",
  statusActive: "*",
  statusIdle: "o",
  statusOk: "+",
  statusFail: "x",
  progressFill: "#",
  progressEmpty: "-",
});

export function glyphsForTier(tier: CapabilityTier): TierGlyphSet {
  switch (tier) {
    case "A":
      return TIER_A_GLYPHS;
    case "B":
      return TIER_B_GLYPHS;
    case "C":
      return TIER_C_GLYPHS;
  }
}

// ── OS-aware modifier key tokens ─────────────────────────────────────

/**
 * Three OS profiles. We accept the canonical Node `process.platform`
 * values (`darwin`, `linux`, `win32`) plus a catch-all `other` for
 * BSDs / Solaris / etc. — they share Linux's keybinds in practice.
 */
export type OSKind = "darwin" | "linux" | "win32" | "other";

/**
 * Map `process.platform` to an OSKind. Pure — accepts an override so
 * tests can deterministically force each branch.
 */
export function detectOS(platform: NodeJS.Platform | string = process.platform): OSKind {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "win32";
  if (platform === "linux") return "linux";
  return "other";
}

/**
 * Canonical action -> per-OS keybind table. The keybind strings are
 * already-formatted user-visible labels (e.g. `⌘P`, not "Cmd+P"). The
 * footer/status bar imports `getKeyLabel` rather than rolling its own
 * conditional so a single edit here flows everywhere.
 *
 * macOS uses ⌘ ⌥ ⌃ ⇧ ⇪ glyphs because those match what Apple's HIG
 * uses on screen — users recognise them instantly. Linux/Windows use
 * the spelled-out forms (`Ctrl+`, `Alt+`, `Shift+`).
 */
export type ActionKey =
  | "quit"
  | "newSession"
  | "openPalette"
  | "openHelp"
  | "submit"
  | "cancel"
  | "interrupt"
  | "togglePlan"
  | "cycleTheme"
  | "scrollUp"
  | "scrollDown"
  | "openTranscript"
  | "openFiles";

interface OSKeyTable {
  readonly darwin: string;
  readonly linux: string;
  readonly win32: string;
}

/**
 * Source-of-truth keybind matrix. Each row = one action; each column =
 * the user-visible label on that OS. The `other` OS falls back to
 * linux because BSDs/etc. inherit Linux conventions.
 */
const KEY_TABLE: Readonly<Record<ActionKey, OSKeyTable>> = Object.freeze({
  quit: { darwin: "⌘Q", linux: "Ctrl+Q", win32: "Alt+F4" },
  newSession: { darwin: "⌘N", linux: "Ctrl+N", win32: "Ctrl+N" },
  openPalette: { darwin: "⌘P", linux: "Ctrl+Shift+P", win32: "Ctrl+Shift+P" },
  openHelp: { darwin: "?", linux: "?", win32: "?" },
  submit: { darwin: "↵", linux: "Enter", win32: "Enter" },
  cancel: { darwin: "Esc", linux: "Esc", win32: "Esc" },
  interrupt: { darwin: "⌃C", linux: "Ctrl+C", win32: "Ctrl+C" },
  togglePlan: { darwin: "⇧⇥", linux: "Shift+Tab", win32: "Shift+Tab" },
  cycleTheme: { darwin: "⌃Y", linux: "Ctrl+Y", win32: "Ctrl+Y" },
  scrollUp: { darwin: "⇞", linux: "PgUp", win32: "PgUp" },
  scrollDown: { darwin: "⇟", linux: "PgDn", win32: "PgDn" },
  openTranscript: { darwin: "⌘T", linux: "Ctrl+T", win32: "Ctrl+T" },
  openFiles: { darwin: "@", linux: "@", win32: "@" },
});

export function getKeyLabel(action: ActionKey, os: OSKind = detectOS()): string {
  const row = KEY_TABLE[action];
  if (os === "darwin") return row.darwin;
  if (os === "win32") return row.win32;
  // linux and `other` both use the linux column.
  return row.linux;
}

/**
 * Whole-keymap accessor — used by the help overlay so every action is
 * listed in one consistent table without N getKeyLabel calls.
 */
export function getKeymapFor(os: OSKind = detectOS()): Readonly<Record<ActionKey, string>> {
  const out: Partial<Record<ActionKey, string>> = {};
  for (const action of Object.keys(KEY_TABLE) as ActionKey[]) {
    out[action] = getKeyLabel(action, os);
  }
  return Object.freeze(out as Record<ActionKey, string>);
}

// ── Width-aware spacing rhythm ───────────────────────────────────────

export interface SpacingForWidth {
  /** Outer padding around the composer frame. */
  readonly composerPaddingX: number;
  /** Gap between the splash and the composer. */
  readonly splashGap: number;
  /** Gap between transcript and composer. */
  readonly transcriptGap: number;
  /** Padding inside the transcript per row. */
  readonly transcriptRowPaddingX: number;
  /** Whether the status bar should render the right-side meta cluster. */
  readonly showStatusMeta: boolean;
}

/**
 * Per-breakpoint spacing bundle. Tight terminals get zero non-essential
 * margin; wide terminals get a comfortable reading rhythm.
 */
export function spacingForWidth(width: WidthBreakpoint): SpacingForWidth {
  switch (width) {
    case "wide":
      return {
        composerPaddingX: 2,
        splashGap: 2,
        transcriptGap: 1,
        transcriptRowPaddingX: 2,
        showStatusMeta: true,
      };
    case "standard":
      return {
        composerPaddingX: 1,
        splashGap: 1,
        transcriptGap: 1,
        transcriptRowPaddingX: 1,
        showStatusMeta: true,
      };
    case "narrow":
      return {
        composerPaddingX: 1,
        splashGap: 1,
        transcriptGap: 0,
        transcriptRowPaddingX: 0,
        showStatusMeta: false,
      };
    case "tight":
      return {
        composerPaddingX: 0,
        splashGap: 0,
        transcriptGap: 0,
        transcriptRowPaddingX: 0,
        showStatusMeta: false,
      };
  }
}

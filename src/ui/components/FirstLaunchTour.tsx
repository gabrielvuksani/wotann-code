/**
 * FirstLaunchTour — in-TUI 4-page tour shown on a fresh install.
 *
 * Mirrors the HelpOverlay pattern (centered Card + KeyHintBar
 * footer + useThemeTone-driven palette) so the tour feels native
 * to the rest of the TUI rather than a one-off splash screen.
 *
 * ── Why a tour instead of just /help? ────────────────────────────
 *   - /help shows ~80 commands; brand-new users don't know what to
 *     look at first. A 4-page tour highlights the FOUR affordances
 *     they will use the next 100 times: composer, slash commands,
 *     status bar, and the fact that WOTANN is cross-surface.
 *   - Discoverability: users who skip the wizard (because they
 *     already have WOTANN_API_KEY set) currently see a black
 *     screen with a blinking cursor. The tour exists for them too.
 *
 * ── Pages ─────────────────────────────────────────────────────────
 *   1. Splash      — "Welcome to WOTANN" + cross-surface tagline.
 *   2. Composer    — multi-line, history, edit-prev, paste hints.
 *   3. Slash Cmds  — / opens picker; the top picks for day one.
 *   4. Status Bar  — context %, model, mode, cost, R·E·B, Ctrl+P.
 *
 * ── Keys ──────────────────────────────────────────────────────────
 *   →, Space, Enter  next page (or onComplete on the last page)
 *   ←                previous page
 *   Tab              jump to the last page (advanced users)
 *   Esc, s           skip — persists markLaunched, calls onSkip
 *   Enter on page 4  complete — persists markLaunched, calls onComplete
 *
 * ── Visual notes ──────────────────────────────────────────────────
 *   No emoji. Norse runes (ᚠᚱᛉ) and box-drawing only — matches the
 *   WOTANN identity laid out in identity.md.
 *
 * ── Quality bars ──────────────────────────────────────────────────
 *   - QB #6 honest defaults: persists the tour as "seen" only when
 *     the user actually completes OR skips it. Crashing mid-tour
 *     does NOT mark launched, so they get another chance next run.
 *   - QB #7 per-mount state: page index lives in React state.
 *   - QB #19 zombie-free: every prop is consumed; the onSkip and
 *     onComplete callbacks are called by real key handlers (verified
 *     by the snapshot test).
 */

import React, { useCallback, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../theme/context.js";
import { glyph, rune } from "../theme/tokens.js";
import { Card, KeyHintBar, type KeyBinding } from "./primitives/index.js";
import { markLaunched } from "../../cli/first-launch-state.js";

export interface FirstLaunchTourProps {
  /** Fires when the user reaches the end and presses Enter. */
  readonly onComplete: () => void;
  /** Fires when the user hits Esc or `s` to skip. */
  readonly onSkip: () => void;
  /**
   * Optional homedir override for the markLaunched persist call —
   * tests inject a tmp dir so they don't write into the real $HOME.
   */
  readonly persistHomeOverride?: string;
}

/** One page of the tour. Keep `body` short — Ink terminals are narrow. */
interface TourPage {
  readonly title: string;
  readonly rune: string;
  /** Body lines rendered one per `<Text>`. */
  readonly body: readonly string[];
  /**
   * Optional dim "tip" line under the body — used for the meta hints
   * like "Press / now to see the popup in action".
   */
  readonly tip?: string;
}

const PAGES: readonly TourPage[] = Object.freeze([
  {
    title: "Welcome to WOTANN",
    rune: rune.ask,
    body: Object.freeze([
      "The All-Father of AI Agent Harnesses.",
      "",
      "Cross-surface (CLI / Desktop / iOS), provider-agnostic,",
      "with ~50 slash commands and 200+ skills.",
      "",
      "This 4-page tour shows you the affordances you'll use",
      "every day. It only fires once — skip with Esc anytime.",
    ]),
    tip: "Press Enter to step through.",
  },
  {
    title: "The Composer",
    rune: rune.relay,
    body: Object.freeze([
      "Type your message at the bottom of the screen.",
      "",
      "  Ctrl+J        new line (multi-line composer)",
      "  ↑ / ↓         scroll prompt history",
      "  Esc Esc       edit the previous message",
      "  Tab           queue a message while one is running",
      "",
      "Bracketed paste is auto-detected; large blocks won't",
      "fragment into separate lines.",
    ]),
    tip: "Multi-line composer · history · queueing · paste-safe.",
  },
  {
    title: "Slash Commands",
    rune: rune.autopilot,
    body: Object.freeze([
      "Type / at the composer to open the inline picker.",
      "",
      "Top picks for day one:",
      "  /help            full command overview",
      "  /skills          browse the skill catalogue",
      "  /cost            check / set your budget",
      "  /tui             configure terminal mode",
      "  /terminal-setup  re-run capability detection",
    ]),
    tip: "/help shows all categories — Session, Config, Tools, …",
  },
  {
    title: "The Status Bar",
    rune: rune.ask,
    body: Object.freeze([
      "The bottom bar updates in real time:",
      "",
      "  context %     how full your context window is",
      "  model         the active provider + model",
      "  mode          plan / agent / yolo",
      "  cost          USD spent this session",
      "  R · E · B     reflexive / explicit / build tool counts",
      "",
      "Ctrl+P opens the full command palette anywhere.",
    ]),
    tip: "Glance at the bar — it answers most 'is it working?' questions.",
  },
]);

const KEY_HINTS_MIDDLE: readonly KeyBinding[] = Object.freeze([
  { keys: "→ / Space / Enter", description: "next" },
  { keys: "←", description: "back" },
  { keys: "Tab", description: "skip ahead" },
  { keys: "Esc / s", description: "skip tour" },
]);

const KEY_HINTS_LAST: readonly KeyBinding[] = Object.freeze([
  { keys: "Enter", description: "done" },
  { keys: "←", description: "back" },
  { keys: "Esc / s", description: "skip" },
]);

export function FirstLaunchTour({
  onComplete,
  onSkip,
  persistHomeOverride,
}: FirstLaunchTourProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [pageIdx, setPageIdx] = useState(0);

  const totalPages = PAGES.length;
  // PAGES is a non-empty const tuple; PAGES[0] is guaranteed defined.
  // The `??` falls back when pageIdx walks past the end. The non-null
  // assertion narrows the type so TypeScript trusts the guarantee.
  const page = (PAGES[pageIdx] ?? PAGES[0])!;
  const isLastPage = pageIdx === totalPages - 1;

  // markLaunched is fire-once: both completion and skip mean the
  // user has now SEEN the tour, so we shouldn't replay it next run.
  // A try/catch keeps a persist failure (read-only FS, etc.) from
  // surfacing a crash to the user mid-onboarding — but we DO log
  // the failure to stderr so a user who sees the tour repeatedly can
  // diagnose why their `~/.wotann/first-launch.json` never lands
  // (e.g. EROFS on a corp-managed Mac, ENOSPC on a CI runner).
  // Logging is non-fatal and doesn't crash the Ink render loop.
  const persistSeen = useCallback(() => {
    try {
      markLaunched(persistHomeOverride ?? undefined);
    } catch (err) {
      // Intentional: tour completion is more important than the
      // persistence side-effect. Worst case the tour fires again
      // next launch — but at least the user gets a log line.
      // eslint-disable-next-line no-console
      console.error(
        "[wotann] FirstLaunchTour: failed to persist first-launch marker:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }, [persistHomeOverride]);

  const handleSkip = useCallback(() => {
    persistSeen();
    onSkip();
  }, [onSkip, persistSeen]);

  const handleComplete = useCallback(() => {
    persistSeen();
    onComplete();
  }, [onComplete, persistSeen]);

  const handleNext = useCallback(() => {
    if (isLastPage) {
      handleComplete();
      return;
    }
    setPageIdx((p) => Math.min(totalPages - 1, p + 1));
  }, [isLastPage, handleComplete, totalPages]);

  const handlePrev = useCallback(() => {
    setPageIdx((p) => Math.max(0, p - 1));
  }, []);

  const handleJumpToLast = useCallback(() => {
    setPageIdx(totalPages - 1);
  }, [totalPages]);

  useInput((input, key) => {
    // Skip — Esc OR the `s`/`S` shortcut. Esc is the universal close
    // in the WOTANN TUI; `s` mirrors the BridgeOptInScreen affordance.
    if (key.escape || input === "s" || input === "S") {
      handleSkip();
      return;
    }
    // Tab jumps to the last page (handy for users who already know
    // WOTANN and just want to dismiss after a quick glance).
    if (key.tab) {
      handleJumpToLast();
      return;
    }
    // Next — right arrow, space, enter.
    if (key.rightArrow || input === " " || key.return) {
      handleNext();
      return;
    }
    // Back — left arrow.
    if (key.leftArrow) {
      handlePrev();
      return;
    }
  });

  const hints = isLastPage ? KEY_HINTS_LAST : KEY_HINTS_MIDDLE;

  return (
    <Card
      tone={tone}
      title={page.title}
      meta={`Page ${pageIdx + 1} of ${totalPages}`}
      accent="primary"
      rune={page.rune}
      paddingY={1}
    >
      {/* Page body — one Text per line so Ink's flex doesn't reflow
          mid-sentence on narrow terminals. */}
      <Box flexDirection="column">
        {page.body.map((line, i) => (
          <Text key={`tour-line-${pageIdx}-${i}`} color={tone.text}>
            {line.length === 0 ? " " : line}
          </Text>
        ))}
      </Box>

      {/* Tip line — dimmer than the body, separated by one blank row.
          Wrapped in a stable empty-string check so we don't render a
          stray blank row when the page has no tip. */}
      {page.tip !== undefined && page.tip.length > 0 && (
        <Box marginTop={1} gap={1}>
          <Text color={tone.rune}>{glyph.pointer}</Text>
          <Text color={tone.muted} italic>
            {page.tip}
          </Text>
        </Box>
      )}

      {/* Page-indicator dots. Filled = current, empty = upcoming.
          A redundant visual cue (the meta shows "Page X of Y"
          already) but very fast to read at a glance. */}
      <Box marginTop={1} gap={1}>
        {PAGES.map((_, i) => (
          <Text key={`tour-dot-${i}`} color={i === pageIdx ? tone.primary : tone.border}>
            {i === pageIdx ? glyph.statusActive : glyph.statusIdle}
          </Text>
        ))}
      </Box>

      {/* Footer key-hint bar. Bindings change on the last page so the
          "Enter = done" message is unambiguous. */}
      <Box marginTop={1}>
        <KeyHintBar bindings={hints} tone={tone} />
      </Box>
    </Card>
  );
}

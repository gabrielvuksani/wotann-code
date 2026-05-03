/**
 * Theme React context — single source of truth for the active palette.
 *
 * Pre-2026-05-03, every component hardcoded `buildTone(PALETTES.dark)`.
 * Switching themes via Ctrl+Y / `/theme` updated `App.tsx` state but
 * leaf components ignored it because they re-read the dark palette
 * unconditionally. User report: "themes don't apply everywhere in the
 * TUI" — this fixes that by threading the active palette through
 * context so every `useThemeTone()` call resolves to the live palette.
 *
 * Why context not props: ~20 leaf components ranging from StatusBar
 * to MemoryInspector to OptionPicker need the active tone. Prop-
 * drilling through Box / Static / wrapper layers creates churn on
 * every refactor. Context is the standard React pattern for cross-
 * cutting design tokens, and Ink supports it natively.
 *
 * Performance: the provider memoises tone+palette together; consumer
 * components only re-render when the palette identity changes (which
 * happens on `/theme switch`, not on every state update).
 */

import React, { createContext, useContext, useMemo } from "react";
import { PALETTES, type Palette } from "../themes.js";
import { buildTone, type Tone } from "./tokens.js";

interface ThemeContextValue {
  readonly palette: Palette;
  readonly tone: Tone;
}

const DEFAULT_VALUE: ThemeContextValue = {
  palette: PALETTES.dark,
  tone: buildTone(PALETTES.dark),
};

const ThemeContext = createContext<ThemeContextValue>(DEFAULT_VALUE);

export function ThemeProvider({
  palette,
  children,
}: {
  readonly palette: Palette;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const value = useMemo<ThemeContextValue>(
    () => ({ palette, tone: buildTone(palette) }),
    [palette],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * Read the active palette + tone from context. Use this in any leaf
 * UI component instead of `buildTone(PALETTES.dark)` so theme cycling
 * propagates to the whole tree.
 */
export function useThemeTone(): ThemeContextValue {
  return useContext(ThemeContext);
}

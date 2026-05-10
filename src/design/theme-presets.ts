/**
 * theme-presets — 10 curated preset themes for WOTANN surfaces.
 *
 * Port of the `theme-factory` skill from anthropics/skills:
 *   https://github.com/anthropics/skills/tree/main/skills/theme-factory
 *
 * Each preset is a self-contained color + typography + accent bundle
 * that can be applied to:
 *   - Desktop GUI (Tauri/React) via CSS variables
 *   - TUI (Ink) via chalk/ansi-color tokens
 *   - iOS via the SwiftUI bridge that consumes design-tokens.ts
 *
 * The presets are NAMED, immutable, and provider-agnostic — they don't
 * depend on which model is running. A user picks a theme via:
 *   - `wotann theme set <name>` (CLI)
 *   - Settings panel (Desktop)
 *   - Settings → Appearance (iOS)
 *
 * The presets are intentionally small — 10 carefully-tuned options
 * beats 100 mediocre ones. Cross-surface accessibility verified
 * (WCAG AA contrast on normal-size text for fg/bg pairs).
 *
 * Quality bars:
 *   - QB#1 immutable: every preset is `Object.freeze`'d
 *   - QB#3 honest: getPreset returns null for unknown names; never throws
 *   - QB#7 stateless: pure functions, no module state
 *   - QB#11 sibling-site: composes WOTANN_TOKENS palette shape;
 *     does not redefine the palette schema
 */

// ── Public types ─────────────────────────────────────────────────────

export type ThemeMode = "light" | "dark";

export interface ThemePreset {
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly mode: ThemeMode;
  readonly accent: string;
  /** Background of the main canvas / chat surface. */
  readonly bg: string;
  /** Foreground (primary text). */
  readonly fg: string;
  /** Muted text — secondary labels, timestamps. */
  readonly muted: string;
  /** Border + separator lines. */
  readonly border: string;
  /** Surface elevation 1 (cards, panels). */
  readonly surface1: string;
  /** Surface elevation 2 (popovers, menus). */
  readonly surface2: string;
  /** Success state (green-family). */
  readonly success: string;
  /** Warning / caution state (yellow-amber-family). */
  readonly warning: string;
  /** Danger / destructive state (red-family). */
  readonly danger: string;
  /** Default monospace font stack. */
  readonly monoFontStack: string;
  /** Default sans-serif font stack. */
  readonly sansFontStack: string;
}

// ── Font stacks ──────────────────────────────────────────────────────

const MONO = "'JetBrains Mono', 'Fira Code', 'SF Mono', 'Menlo', monospace";
const SANS = "'Inter', '-apple-system', 'Helvetica Neue', sans-serif";
const SERIF = "'EB Garamond', 'Georgia', serif";

// ── 10 curated presets ───────────────────────────────────────────────

export const THEME_PRESETS: Readonly<Record<string, ThemePreset>> = Object.freeze({
  // 1. Default — neutral light
  default: Object.freeze({
    name: "default",
    displayName: "Default",
    description: "Neutral light theme; tuned for long sessions and good contrast",
    mode: "light",
    accent: "#0066cc",
    bg: "#ffffff",
    fg: "#1a1a1a",
    muted: "#6b7280",
    border: "#e5e7eb",
    surface1: "#f9fafb",
    surface2: "#f3f4f6",
    success: "#16a34a",
    warning: "#eab308",
    danger: "#dc2626",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 2. Midnight — neutral dark
  midnight: Object.freeze({
    name: "midnight",
    displayName: "Midnight",
    description: "Pure dark theme for night sessions; blue accent",
    mode: "dark",
    accent: "#5eafff",
    bg: "#0a0a0a",
    fg: "#f5f5f5",
    muted: "#a1a1aa",
    border: "#27272a",
    surface1: "#18181b",
    surface2: "#27272a",
    success: "#22c55e",
    warning: "#facc15",
    danger: "#ef4444",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 3. Norse — WOTANN's namesake; runic dark
  norse: Object.freeze({
    name: "norse",
    displayName: "Norse",
    description: "Cold-iron dark theme; WOTANN signature; bronze accent",
    mode: "dark",
    accent: "#cd7f32",
    bg: "#0d1117",
    fg: "#e6edf3",
    muted: "#8b949e",
    border: "#30363d",
    surface1: "#161b22",
    surface2: "#1f2933",
    success: "#3fb950",
    warning: "#d29922",
    danger: "#f85149",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 4. Solarized Light
  "solarized-light": Object.freeze({
    name: "solarized-light",
    displayName: "Solarized Light",
    description: "Ethan Schoonover's classic; high-contrast yellow-paper",
    mode: "light",
    accent: "#268bd2",
    bg: "#fdf6e3",
    fg: "#073642",
    muted: "#586e75",
    border: "#eee8d5",
    surface1: "#eee8d5",
    surface2: "#e8dec1",
    success: "#859900",
    warning: "#b58900",
    danger: "#dc322f",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 5. Solarized Dark
  "solarized-dark": Object.freeze({
    name: "solarized-dark",
    displayName: "Solarized Dark",
    description: "Ethan Schoonover's classic; cyan-base dark",
    mode: "dark",
    accent: "#268bd2",
    bg: "#002b36",
    fg: "#fdf6e3",
    muted: "#93a1a1",
    border: "#073642",
    surface1: "#073642",
    surface2: "#0f4456",
    success: "#859900",
    warning: "#b58900",
    danger: "#dc322f",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 6. Sepia Reading — warm low-blue light theme
  sepia: Object.freeze({
    name: "sepia",
    displayName: "Sepia Reading",
    description: "Warm reading mode; reduced blue light",
    mode: "light",
    accent: "#a0522d",
    bg: "#f4ecd8",
    fg: "#3a2e1f",
    muted: "#7a6a4a",
    border: "#d4c8a8",
    surface1: "#ede1c5",
    surface2: "#e0d2b0",
    success: "#5b7332",
    warning: "#9a7d2e",
    danger: "#a83c2c",
    monoFontStack: MONO,
    sansFontStack: SERIF,
  }),

  // 7. Forest — green-tinted dark
  forest: Object.freeze({
    name: "forest",
    displayName: "Forest",
    description: "Green-tinted dark; gentle on eyes",
    mode: "dark",
    accent: "#7eb77f",
    bg: "#0f1a14",
    fg: "#e8f0e2",
    muted: "#a3b8a3",
    border: "#1e3326",
    surface1: "#15241b",
    surface2: "#1e3326",
    success: "#56a35a",
    warning: "#d2c150",
    danger: "#c45c4f",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 8. Mono — pure black-and-white
  mono: Object.freeze({
    name: "mono",
    displayName: "Mono",
    description: "Pure black-and-white; high-contrast monochrome",
    mode: "light",
    accent: "#000000",
    bg: "#ffffff",
    fg: "#000000",
    muted: "#666666",
    border: "#cccccc",
    surface1: "#f5f5f5",
    surface2: "#e5e5e5",
    success: "#000000",
    warning: "#000000",
    danger: "#000000",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 9. High Contrast (WCAG AAA, accessibility)
  "high-contrast": Object.freeze({
    name: "high-contrast",
    displayName: "High Contrast",
    description: "WCAG AAA contrast; for low-vision users",
    mode: "dark",
    accent: "#ffff00",
    bg: "#000000",
    fg: "#ffffff",
    muted: "#cccccc",
    border: "#ffffff",
    surface1: "#1a1a1a",
    surface2: "#333333",
    success: "#00ff00",
    warning: "#ffff00",
    danger: "#ff0000",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),

  // 10. Anthropic — brand-aligned (per anthropics/skills brand-guidelines)
  anthropic: Object.freeze({
    name: "anthropic",
    displayName: "Anthropic",
    description: "Anthropic brand colors; clay + steel + sage",
    mode: "light",
    accent: "#d97757",
    bg: "#fafaf7",
    fg: "#1a1a1a",
    muted: "#666666",
    border: "#e8e6dc",
    surface1: "#f0eee5",
    surface2: "#e8e6dc",
    success: "#788c5d",
    warning: "#d97757",
    danger: "#a83c2c",
    monoFontStack: MONO,
    sansFontStack: SANS,
  }),
});

// ── Public API ───────────────────────────────────────────────────────

/** Return the preset by name, or null if unknown. */
export function getPreset(name: string): ThemePreset | null {
  return THEME_PRESETS[name] ?? null;
}

/** Return all preset names in stable insertion order. */
export function listPresetNames(): readonly string[] {
  return Object.freeze(Object.keys(THEME_PRESETS)) as readonly string[];
}

/** Return all preset names that match the given mode. */
export function listPresetsByMode(mode: ThemeMode): readonly string[] {
  const out: string[] = [];
  for (const name of listPresetNames()) {
    const p = THEME_PRESETS[name];
    if (p && p.mode === mode) out.push(name);
  }
  return Object.freeze(out) as readonly string[];
}

/**
 * Render a preset as a CSS variables block.
 * Output is deterministic for diffing.
 */
export function presetToCssVars(preset: ThemePreset): string {
  const vars = [
    `--accent: ${preset.accent}`,
    `--bg: ${preset.bg}`,
    `--fg: ${preset.fg}`,
    `--muted: ${preset.muted}`,
    `--border: ${preset.border}`,
    `--surface-1: ${preset.surface1}`,
    `--surface-2: ${preset.surface2}`,
    `--success: ${preset.success}`,
    `--warning: ${preset.warning}`,
    `--danger: ${preset.danger}`,
    `--font-mono: ${preset.monoFontStack}`,
    `--font-sans: ${preset.sansFontStack}`,
  ];
  return vars.map((v) => `  ${v};`).join("\n");
}

/**
 * Wrap CSS vars in a :root selector with `data-theme="<name>"` attribute
 * for dynamic theming.
 */
export function presetToCssBlock(preset: ThemePreset): string {
  return `:root[data-theme="${preset.name}"] {\n${presetToCssVars(preset)}\n}`;
}

/**
 * Tests for the canonical WOTANN design tokens.
 *
 * These tests enforce the invariants that downstream emitters rely on:
 * - Each of the 5 canonical palettes has all 19 color token keys.
 * - Tokens stay in sync with the src/ui/themes.ts palette interface
 *   (regression-lock: same keys, same values).
 * - Spacing / radius / motion tokens are typed CSS-compatible numerics.
 */
import { describe, it, expect } from "vitest";
import {
  WOTANN_TOKENS,
  COLOR_TOKEN_KEYS,
  REQUIRED_COLOR_TOKEN_KEYS,
  OPTIONAL_COLOR_TOKEN_KEYS,
  ALL_COLOR_TOKEN_KEYS,
  CANONICAL_PALETTES,
  assertPaletteComplete,
  formatShadowLayer,
  rgbaString,
} from "../../src/design/tokens.js";
import { PALETTES } from "../../src/ui/themes.js";

describe("WOTANN_TOKENS canonical token graph", () => {
  it("exposes all 5 canonical palettes", () => {
    expect(Object.keys(WOTANN_TOKENS.palettes).sort()).toEqual(
      [...CANONICAL_PALETTES].sort(),
    );
  });

  it("every palette has all 19 REQUIRED color token keys", () => {
    // The optional `rune` key is checked separately below; the required
    // 19 must be present on every palette.
    for (const name of CANONICAL_PALETTES) {
      const palette = WOTANN_TOKENS.palettes[name];
      for (const key of REQUIRED_COLOR_TOKEN_KEYS) {
        expect(typeof palette[key], `${name}.${key}`).toBe("string");
        expect(palette[key]!.length, `${name}.${key} non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it("rune is the only optional key, present on dark/sepia/monochrome", () => {
    expect(OPTIONAL_COLOR_TOKEN_KEYS).toEqual(["rune"]);
    const palettesWithRune = CANONICAL_PALETTES.filter(
      (n) => typeof WOTANN_TOKENS.palettes[n].rune === "string",
    );
    // dark / sepia / monochrome carry rune; light / high-contrast do not.
    expect(palettesWithRune.sort()).toEqual(["dark", "monochrome", "sepia"].sort());
  });

  it("19 × 5 + 3 rune overrides = 98 total palette-color tokens", () => {
    // 19 base color tokens × 5 canonical palettes = 95, plus an optional
    // `rune` color on the dark/sepia/monochrome palettes (the v2 TUI
    // redesign — see docs/audit-2026-05-15/tui-revamp-design.md §4.3 —
    // separated Norse-rune signature from accent so the runes finally
    // pop visually). light + high-contrast inherit (rune = accent), so
    // the rune key is absent there. Net: 95 + 3 = 98.
    let count = 0;
    for (const name of CANONICAL_PALETTES) {
      count += Object.keys(WOTANN_TOKENS.palettes[name]).length;
    }
    expect(count).toBe(98);
  });

  it("all color values are valid 6-digit hex", () => {
    const HEX_RE = /^#[0-9a-fA-F]{6}$/;
    for (const name of CANONICAL_PALETTES) {
      const palette = WOTANN_TOKENS.palettes[name];
      for (const key of REQUIRED_COLOR_TOKEN_KEYS) {
        expect(palette[key], `${name}.${key}`).toMatch(HEX_RE);
      }
      // Only check rune when present — the `?` key skips light / hc.
      const rune = palette.rune;
      if (typeof rune === "string") {
        expect(rune, `${name}.rune`).toMatch(HEX_RE);
      }
    }
  });

  it("palettes in tokens.ts match src/ui/themes.ts (regression lock)", () => {
    // This is the key invariant: tokens.ts re-exports themes.ts PALETTES.
    // If anyone tries to fork the palette, this test fails.
    expect(WOTANN_TOKENS.palettes).toBe(PALETTES);
  });

  it("COLOR_TOKEN_KEYS length is 19 (required only); ALL is 20 with rune", () => {
    expect(COLOR_TOKEN_KEYS.length).toBe(19);
    expect(REQUIRED_COLOR_TOKEN_KEYS.length).toBe(19);
    expect(OPTIONAL_COLOR_TOKEN_KEYS).toEqual(["rune"]);
    expect(ALL_COLOR_TOKEN_KEYS.length).toBe(20);
    expect(ALL_COLOR_TOKEN_KEYS).toContain("rune");
  });

  it("REQUIRED_COLOR_TOKEN_KEYS is identical to COLOR_TOKEN_KEYS (alias)", () => {
    // The two names exist for readability — REQUIRED_* makes the
    // semantics explicit at call sites where it matters.
    expect(REQUIRED_COLOR_TOKEN_KEYS).toBe(COLOR_TOKEN_KEYS);
  });
});

describe("Typography tokens", () => {
  it("has 8 font sizes, 4 weights, 3 line heights, 3 letter spacings", () => {
    expect(Object.keys(WOTANN_TOKENS.typography.size).length).toBe(8);
    expect(Object.keys(WOTANN_TOKENS.typography.weight).length).toBe(4);
    expect(Object.keys(WOTANN_TOKENS.typography.lineHeight).length).toBe(3);
    expect(Object.keys(WOTANN_TOKENS.typography.letterSpacing).length).toBe(3);
  });

  it("font sizes are monotonically increasing", () => {
    const sizes = Object.values(WOTANN_TOKENS.typography.size);
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i], `size[${i}] > size[${i - 1}]`).toBeGreaterThan(sizes[i - 1]!);
    }
  });

  it("weights match standard CSS values", () => {
    expect(WOTANN_TOKENS.typography.weight.regular).toBe(400);
    expect(WOTANN_TOKENS.typography.weight.medium).toBe(500);
    expect(WOTANN_TOKENS.typography.weight.semibold).toBe(600);
    expect(WOTANN_TOKENS.typography.weight.bold).toBe(700);
  });

  it("font families include system fallbacks", () => {
    expect(WOTANN_TOKENS.typography.family.sans).toContain("system-ui");
    expect(WOTANN_TOKENS.typography.family.mono).toContain("monospace");
  });
});

describe("Spacing tokens", () => {
  it("follows 4px base grid", () => {
    for (const v of Object.values(WOTANN_TOKENS.spacing)) {
      expect(v % 4, `spacing=${v} is multiple of 4`).toBe(0);
    }
  });

  it("is monotonically increasing", () => {
    const values = Object.values(WOTANN_TOKENS.spacing);
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1]!);
    }
  });
});

describe("Radius tokens", () => {
  it("includes sharp (0), standard grid, and pill (999)", () => {
    expect(WOTANN_TOKENS.radius.none).toBe(0);
    expect(WOTANN_TOKENS.radius.pill).toBe(999);
    expect(WOTANN_TOKENS.radius.round).toBe(9999);
  });
});

describe("Shadow tokens", () => {
  it("has none, sm, md, lg, xl slots", () => {
    expect(WOTANN_TOKENS.shadow.none).toBeNull();
    expect(Array.isArray(WOTANN_TOKENS.shadow.sm)).toBe(true);
    expect(Array.isArray(WOTANN_TOKENS.shadow.md)).toBe(true);
    expect(Array.isArray(WOTANN_TOKENS.shadow.lg)).toBe(true);
    expect(Array.isArray(WOTANN_TOKENS.shadow.xl)).toBe(true);
  });

  it("shadow layers have all required numeric fields", () => {
    const layer = WOTANN_TOKENS.shadow.md[0]!;
    expect(typeof layer.x).toBe("number");
    expect(typeof layer.y).toBe("number");
    expect(typeof layer.blur).toBe("number");
    expect(typeof layer.spread).toBe("number");
    expect(layer.color.a).toBeGreaterThan(0);
    expect(layer.color.a).toBeLessThanOrEqual(1);
  });

  it("formatShadowLayer emits valid CSS", () => {
    const layer = WOTANN_TOKENS.shadow.sm[0]!;
    const css = formatShadowLayer(layer);
    expect(css).toMatch(/^-?\d+px -?\d+px \d+px -?\d+px rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  });
});

describe("Motion tokens", () => {
  it("durations are ms numbers", () => {
    for (const v of Object.values(WOTANN_TOKENS.motion.duration)) {
      expect(typeof v).toBe("number");
      expect(v).toBeGreaterThan(0);
    }
  });

  it("easing curves are cubic-bezier tuples", () => {
    for (const curve of Object.values(WOTANN_TOKENS.motion.easing)) {
      expect(curve.length).toBe(4);
      for (const n of curve) expect(typeof n).toBe("number");
    }
  });
});

describe("assertPaletteComplete", () => {
  it("passes for a valid palette WITH the optional rune key", () => {
    // Cast: Palette is a fixed shape (no index signature) but
    // assertPaletteComplete accepts the open Record form so it can
    // also validate user-loaded palette JSON. The runtime shape is
    // identical; the cast just bridges the type-system view.
    expect(() =>
      assertPaletteComplete(WOTANN_TOKENS.palettes.dark as unknown as Record<string, unknown>),
    ).not.toThrow();
  });

  it("passes for a valid palette WITHOUT the optional rune key", () => {
    // light + high-contrast omit `rune` — that's valid by design.
    expect(() =>
      assertPaletteComplete(WOTANN_TOKENS.palettes.light as unknown as Record<string, unknown>),
    ).not.toThrow();
    expect(() =>
      assertPaletteComplete(
        WOTANN_TOKENS.palettes["high-contrast"] as unknown as Record<string, unknown>,
      ),
    ).not.toThrow();
  });

  it("throws on missing required keys", () => {
    const partial = { ...WOTANN_TOKENS.palettes.dark } as Record<string, unknown>;
    delete partial.accent;
    expect(() => assertPaletteComplete(partial)).toThrow(/accent/);
  });

  it("throws on non-string required keys", () => {
    const bad = { ...WOTANN_TOKENS.palettes.dark, accent: 123 } as unknown as Record<
      string,
      unknown
    >;
    expect(() => assertPaletteComplete(bad)).toThrow(/accent/);
  });

  it("throws when the optional rune key is present but not a string", () => {
    // A present-but-malformed optional key is still a contract violation —
    // it means the producer intended to set rune, just typo'd the value.
    const bad = { ...WOTANN_TOKENS.palettes.dark, rune: 999 } as unknown as Record<
      string,
      unknown
    >;
    expect(() => assertPaletteComplete(bad)).toThrow(/rune/);
  });

  it("does NOT throw when the optional rune key is absent", () => {
    const noRune = { ...WOTANN_TOKENS.palettes.dark } as Record<string, unknown>;
    delete noRune.rune;
    expect(() => assertPaletteComplete(noRune)).not.toThrow();
  });
});

describe("rgbaString", () => {
  it("formats rgba tuples", () => {
    expect(rgbaString({ r: 10, g: 20, b: 30, a: 0.5 })).toBe("rgba(10, 20, 30, 0.5)");
  });
});

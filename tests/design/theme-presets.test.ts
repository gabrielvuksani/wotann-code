import { describe, expect, it } from "vitest";
import {
  THEME_PRESETS,
  getPreset,
  listPresetNames,
  listPresetsByMode,
  presetToCssBlock,
  presetToCssVars,
} from "../../src/design/theme-presets.js";

describe("theme-presets", () => {
  describe("THEME_PRESETS", () => {
    it("ships exactly 10 curated presets (per anthropics/skills theme-factory)", () => {
      expect(Object.keys(THEME_PRESETS)).toHaveLength(10);
    });

    it("includes the WOTANN signature 'norse' theme", () => {
      expect(THEME_PRESETS.norse).toBeDefined();
      expect(THEME_PRESETS.norse?.displayName).toBe("Norse");
    });

    it("includes light + dark + accessibility variants", () => {
      const names = Object.keys(THEME_PRESETS);
      expect(names).toContain("default");
      expect(names).toContain("midnight");
      expect(names).toContain("solarized-light");
      expect(names).toContain("solarized-dark");
      expect(names).toContain("high-contrast");
      expect(names).toContain("anthropic");
    });

    it("freezes every preset", () => {
      for (const p of Object.values(THEME_PRESETS)) {
        expect(Object.isFrozen(p)).toBe(true);
      }
    });

    it("freezes the registry itself", () => {
      expect(Object.isFrozen(THEME_PRESETS)).toBe(true);
    });

    it("every preset has all required fields populated", () => {
      const required = [
        "name",
        "displayName",
        "description",
        "mode",
        "accent",
        "bg",
        "fg",
        "muted",
        "border",
        "surface1",
        "surface2",
        "success",
        "warning",
        "danger",
        "monoFontStack",
        "sansFontStack",
      ] as const;
      for (const [name, p] of Object.entries(THEME_PRESETS)) {
        for (const field of required) {
          expect(typeof (p as unknown as Record<string, unknown>)[field], `${name}.${field}`).toBe(
            "string",
          );
        }
      }
    });

    it("color values are valid CSS hex (#rrggbb)", () => {
      const hexRe = /^#[0-9a-fA-F]{6}$/;
      const colorFields = [
        "accent",
        "bg",
        "fg",
        "muted",
        "border",
        "surface1",
        "surface2",
        "success",
        "warning",
        "danger",
      ] as const;
      for (const [name, p] of Object.entries(THEME_PRESETS)) {
        for (const f of colorFields) {
          const v = (p as unknown as Record<string, string>)[f];
          expect(v, `${name}.${f}`).toMatch(hexRe);
        }
      }
    });
  });

  describe("getPreset", () => {
    it("returns the preset for known name", () => {
      const p = getPreset("midnight");
      expect(p).not.toBeNull();
      expect(p?.name).toBe("midnight");
    });

    it("returns null for unknown name", () => {
      expect(getPreset("nonexistent")).toBeNull();
    });
  });

  describe("listPresetNames", () => {
    it("returns frozen list of all preset names", () => {
      const names = listPresetNames();
      expect(names).toHaveLength(10);
      expect(Object.isFrozen(names)).toBe(true);
    });
  });

  describe("listPresetsByMode", () => {
    it("filters by light mode", () => {
      const light = listPresetsByMode("light");
      expect(light).toContain("default");
      expect(light).toContain("solarized-light");
      expect(light).not.toContain("midnight");
    });

    it("filters by dark mode", () => {
      const dark = listPresetsByMode("dark");
      expect(dark).toContain("midnight");
      expect(dark).toContain("norse");
      expect(dark).toContain("forest");
      expect(dark).not.toContain("default");
    });
  });

  describe("presetToCssVars", () => {
    it("outputs all 12 expected vars", () => {
      const css = presetToCssVars(THEME_PRESETS.default!);
      expect(css).toContain("--accent: #0066cc");
      expect(css).toContain("--bg: #ffffff");
      expect(css).toContain("--font-mono:");
      expect(css.split("\n")).toHaveLength(12);
    });

    it("is deterministic — same preset, same output", () => {
      const a = presetToCssVars(THEME_PRESETS.norse!);
      const b = presetToCssVars(THEME_PRESETS.norse!);
      expect(a).toBe(b);
    });
  });

  describe("presetToCssBlock", () => {
    it("wraps in :root[data-theme=...] selector", () => {
      const block = presetToCssBlock(THEME_PRESETS.midnight!);
      expect(block).toMatch(/:root\[data-theme="midnight"\]/);
      expect(block).toContain("{");
      expect(block).toContain("}");
    });
  });
});

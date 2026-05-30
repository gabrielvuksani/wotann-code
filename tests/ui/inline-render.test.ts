/**
 * Inline-render gate — the single switch that selects the AppV4
 * main-buffer + <Static> render path. Default OFF during phased rollout.
 */
import { describe, it, expect } from "vitest";
import { isInlineRenderRequested } from "../../src/ui/inline-render.js";

describe("isInlineRenderRequested", () => {
  it("defaults OFF when the env var is unset", () => {
    expect(isInlineRenderRequested({})).toBe(false);
  });

  it("is ON for truthy values, case- and whitespace-insensitive", () => {
    for (const value of ["1", "true", "TRUE", "Yes", " on ", "  1  "]) {
      expect(isInlineRenderRequested({ WOTANN_TUI_INLINE: value })).toBe(true);
    }
  });

  it("is OFF for falsey / unrelated values", () => {
    for (const value of ["0", "false", "no", "off", "", "ink", "x"]) {
      expect(isInlineRenderRequested({ WOTANN_TUI_INLINE: value })).toBe(false);
    }
  });
});

/**
 * Tests for the TUI shell resolvers — `resolveTuiLegacyOptOut`,
 * `resolveTuiV3Variant`, `resolveTuiV2Variant`.
 *
 * V3 is the default now (a4daaad-style flip — see the bootstrap
 * comment). These tests lock down the truth table so the next
 * default-flip (v4) follows the same shape without breaking the
 * v3-opt-in launch scripts that pinned `WOTANN_TUI_V3=composer-frame`
 * during soak.
 *
 * Truth table:
 *   legacy   |  v3 var      |  v2 var      |  argv          |  result
 *   ─────────────────────────────────────────────────────────────────
 *   "1"      |  (any)       |  (any)       |  (any)         |  legacy
 *   (unset)  |  unset       |  (any)       |  (none)        |  v3 (default)
 *   (unset)  |  "0"         |  (any)       |  (none)        |  null (v3 disabled)
 *   (unset)  |  unset       |  (any)       |  --no-tui-v3   |  null (v3 disabled)
 *   (unset)  |  "composer"  |  (any)       |  (none)        |  v3 (back-compat opt-in)
 */

import { describe, it, expect } from "vitest";
import {
  resolveTuiLegacyOptOut,
  resolveTuiV3Variant,
  resolveTuiV2Variant,
} from "../../src/ui/bootstrap.js";

describe("resolveTuiLegacyOptOut", () => {
  it("returns null when env and argv are unset", () => {
    expect(resolveTuiLegacyOptOut([], undefined)).toBe(null);
  });

  it("returns 'legacy' for WOTANN_TUI_LEGACY=1", () => {
    expect(resolveTuiLegacyOptOut([], "1")).toBe("legacy");
  });

  it("returns 'legacy' for truthy variants", () => {
    expect(resolveTuiLegacyOptOut([], "true")).toBe("legacy");
    expect(resolveTuiLegacyOptOut([], "yes")).toBe("legacy");
    expect(resolveTuiLegacyOptOut([], "ON")).toBe("legacy");
  });

  it("treats 0/false/off/no as not-set", () => {
    expect(resolveTuiLegacyOptOut([], "0")).toBe(null);
    expect(resolveTuiLegacyOptOut([], "false")).toBe(null);
    expect(resolveTuiLegacyOptOut([], "off")).toBe(null);
    expect(resolveTuiLegacyOptOut([], "no")).toBe(null);
  });

  it("returns 'legacy' for --tui-legacy in argv", () => {
    expect(resolveTuiLegacyOptOut(["node", "wotann", "--tui-legacy"], undefined)).toBe(
      "legacy",
    );
  });

  it("accepts the --legacy-tui spelling too", () => {
    expect(resolveTuiLegacyOptOut(["node", "wotann", "--legacy-tui"], undefined)).toBe(
      "legacy",
    );
  });

  it("ignores unrelated argv tokens", () => {
    expect(resolveTuiLegacyOptOut(["node", "--legacy"], undefined)).toBe(null);
  });
});

describe("resolveTuiV3Variant (default-on)", () => {
  it("returns 'composer-frame' when env and argv are unset (DEFAULT)", () => {
    expect(resolveTuiV3Variant([], undefined)).toBe("composer-frame");
  });

  it("returns 'composer-frame' for the explicit opt-in env (back-compat)", () => {
    expect(resolveTuiV3Variant([], "composer-frame")).toBe("composer-frame");
  });

  it("returns null when WOTANN_TUI_V3=0", () => {
    expect(resolveTuiV3Variant([], "0")).toBe(null);
  });

  it("returns null when WOTANN_TUI_V3=off / false / no", () => {
    expect(resolveTuiV3Variant([], "off")).toBe(null);
    expect(resolveTuiV3Variant([], "false")).toBe(null);
    expect(resolveTuiV3Variant([], "no")).toBe(null);
  });

  it("returns null when --no-tui-v3 is in argv", () => {
    expect(resolveTuiV3Variant(["node", "wotann", "--no-tui-v3"], undefined)).toBe(null);
  });

  it("treats arbitrary strings as a default-yes (forward compat for future variants)", () => {
    // Unknown values fall through to the default. This is intentional: a
    // future "WOTANN_TUI_V3=ultra" should mount v3 (the latest), not null.
    expect(resolveTuiV3Variant([], "ultra")).toBe("composer-frame");
  });

  it("argv --no-tui-v3 wins over env opt-in", () => {
    expect(
      resolveTuiV3Variant(["node", "wotann", "--no-tui-v3"], "composer-frame"),
    ).toBe(null);
  });
});

describe("resolveTuiV2Variant (opt-in only)", () => {
  it("returns null by default", () => {
    expect(resolveTuiV2Variant([], undefined)).toBe(null);
  });

  it("returns 'composer' for WOTANN_TUI_V2=composer", () => {
    expect(resolveTuiV2Variant([], "composer")).toBe("composer");
  });

  it("returns 'composer' for --tui-v2 in argv", () => {
    expect(resolveTuiV2Variant(["node", "wotann", "--tui-v2"], undefined)).toBe(
      "composer",
    );
  });
});

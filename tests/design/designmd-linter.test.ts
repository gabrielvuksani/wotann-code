/**
 * Tests for DESIGN.md linter.
 */
import { describe, it, expect } from "vitest";
import { parseDesignMd } from "../../src/design/designmd-parser.js";
import { lintDesignMd, contrastRatio } from "../../src/design/designmd-linter.js";

function lint(src: string) {
  return lintDesignMd(parseDesignMd(src));
}

describe("lintDesignMd", () => {
  it("reports zero errors for a valid DESIGN.md with high-contrast pairs", () => {
    const src = `---
name: Valid
colors:
  ink: "#000000"
  paper: "#FFFFFF"
  accent: "#B8422E"
spacing:
  sm: 8px
pairs:
  body:
    fg: "{colors.ink}"
    bg: "{colors.paper}"
---

## Colors

- **Ink (#000000):** Deep text color used for body copy and headlines.
- **Paper (#FFFFFF):** Background canvas color.
`;
    const report = lint(src);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it("flags an unresolved token alias as an error", () => {
    const src = `---
colors:
  primary: "{colors.does-not-exist}"
---
`;
    const report = lint(src);
    const codes = report.errors.map((e) => e.code);
    expect(codes).toContain("alias.unresolved");
    expect(report.errors[0]?.message).toContain("colors.does-not-exist");
  });

  it("flags a low-contrast pair as a WCAG AA error", () => {
    const src = `---
colors:
  faded: "#AAAAAA"
  paper: "#FFFFFF"
pairs:
  body:
    fg: "{colors.faded}"
    bg: "{colors.paper}"
---
`;
    const report = lint(src);
    const codes = report.errors.map((e) => e.code);
    expect(codes).toContain("wcag.aa.contrast");
  });

  it("warns when a token annotation has no rationale", () => {
    const src = `---
colors:
  ink: "#000000"
---

## Colors

- **Ink (#000000):**
`;
    const report = lint(src);
    const codes = report.warnings.map((w) => w.code);
    expect(codes).toContain("rationale.empty");
  });

  it("passes WCAG AA at the boundary (#767676 on white = 4.54:1)", () => {
    // contrastRatio("#767676", "#FFFFFF") computes to ~4.54, above the 4.5 threshold.
    expect(contrastRatio("#767676", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    const src = `---
colors:
  body: "#767676"
  paper: "#FFFFFF"
pairs:
  text:
    fg: "{colors.body}"
    bg: "{colors.paper}"
---
`;
    const report = lint(src);
    expect(report.errors.filter((e) => e.code === "wcag.aa.contrast")).toEqual([]);
  });

  it("fails WCAG AA just below the boundary (#777777 on white ≈ 4.48:1)", () => {
    expect(contrastRatio("#777777", "#FFFFFF")).toBeLessThan(4.5);
    const src = `---
colors:
  body: "#777777"
  paper: "#FFFFFF"
pairs:
  text:
    fg: "{colors.body}"
    bg: "{colors.paper}"
---
`;
    const report = lint(src);
    const wcag = report.errors.filter((e) => e.code === "wcag.aa.contrast");
    expect(wcag.length).toBe(1);
    expect(wcag[0]?.message).toContain("4.5:1");
  });

  it("reports an empty token value as a structural error", () => {
    const src = `---
colors:
  primary: ""
---
`;
    const report = lint(src);
    const codes = report.errors.map((e) => e.code);
    expect(codes).toContain("token.missing-value");
  });

  it("resolves aliases through component pairs before checking contrast", () => {
    // Component pairs of nearly-identical greys must still be caught.
    const src = `---
colors:
  grey-1: "#888888"
  grey-2: "#999999"
components:
  button-faint:
    pair:
      fg: "{colors.grey-1}"
      bg: "{colors.grey-2}"
---
`;
    const report = lint(src);
    const wcag = report.errors.find((e) => e.code === "wcag.aa.contrast");
    expect(wcag).toBeDefined();
    expect(wcag?.message).toContain("components.button-faint.pair");
  });
});

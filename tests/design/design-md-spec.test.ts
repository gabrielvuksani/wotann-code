/**
 * Tests for design-md-spec.ts (Port B parser) and design-lint.ts.
 *
 * Verifies:
 *   - parseDesignMdSpec produces typed Token entries with correct roles
 *   - lintDesignMd flags undefined, unused, mis-named, and invalid-color tokens
 *   - empty source map surfaces the NO_SOURCES coverage warning
 */
import { describe, it, expect } from "vitest";
import {
  parseDesignMdSpec,
  listTokenNames,
  tokensByRole,
  ALL_TOKEN_ROLES,
} from "../../src/design/design-md-spec.js";
import {
  lintDesignMd,
  formatLintReport,
  type LintReport,
} from "../../src/cli/commands/design-lint.js";

const HAPPY_DOC = `---
tokens:
  color:
    primary: "#1A1C1E"
    accent: "rgb(123, 45, 67)"
  spacing:
    sm: "8px"
    md: 16
  typography:
    h1:
      fontFamily: Inter
      fontSize: "32px"
      fontWeight: 700
  radius:
    sm: "4px"
  shadow:
    low: "0 1px 2px rgba(0,0,0,0.05)"
---

## Rationale
The neutral palette grounds the marketing site.
`;

const BAD_COLOR_DOC = `---
tokens:
  color:
    primary: "not-a-color"
    accent: "#abc"
---
`;

const BAD_NAMING_DOC = `---
tokens:
  color:
    PrimaryColor: "#fff"
    okay-leaf: "#000"
---
`;

describe("parseDesignMdSpec", () => {
  it("parses every supported token role", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const names = listTokenNames(doc);
    expect(names).toContain("color.primary");
    expect(names).toContain("color.accent");
    expect(names).toContain("spacing.sm");
    expect(names).toContain("spacing.md");
    expect(names).toContain("typography.h1");
    expect(names).toContain("radius.sm");
    expect(names).toContain("shadow.low");
  });

  it("typography values are coerced to TypographyValue objects", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const typo = doc.tokens.get("typography.h1");
    expect(typo).toBeDefined();
    expect(typo!.role).toBe("typography");
    expect(typeof typo!.value).toBe("object");
    if (typeof typo!.value === "object") {
      expect(typo!.value.fontFamily).toBe("Inter");
      expect(typo!.value.fontSize).toBe("32px");
      expect(typo!.value.fontWeight).toBe(700);
    }
  });

  it("numeric spacing values are coerced to '{n}px'", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const md = doc.tokens.get("spacing.md");
    expect(md).toBeDefined();
    expect(md!.value).toBe("16px");
  });

  it("groups tokens by role", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const colors = tokensByRole(doc, "color");
    expect(colors).toHaveLength(2);
    expect(colors.map((t) => t.name).sort()).toEqual(["color.accent", "color.primary"]);
  });

  it("ALL_TOKEN_ROLES exposes the expected set", () => {
    expect([...ALL_TOKEN_ROLES].sort()).toEqual([
      "color",
      "radius",
      "shadow",
      "spacing",
      "typography",
    ]);
  });

  it("returns empty doc when no frontmatter", () => {
    const doc = parseDesignMdSpec("# No frontmatter here\nJust prose.\n");
    expect(doc.tokens.size).toBe(0);
  });

  it("throws on unclosed frontmatter fence", () => {
    expect(() => parseDesignMdSpec("---\ntokens: {}\n# never closes\n")).toThrow(
      /no matching closing fence/,
    );
  });

  it("throws on malformed YAML inside frontmatter", () => {
    expect(() => parseDesignMdSpec("---\ntokens: {{ broken\n---\n")).toThrow(
      /invalid YAML frontmatter/,
    );
  });
});

describe("lintDesignMd", () => {
  it("flags color values that aren't valid CSS colors", () => {
    const doc = parseDesignMdSpec(BAD_COLOR_DOC);
    const report = lintDesignMd({ doc, sources: new Map() });
    const colorErrors = report.findings.filter((f) => f.code === "INVALID_COLOR");
    expect(colorErrors).toHaveLength(1);
    expect(colorErrors[0]!.message).toMatch(/color\.primary/);
  });

  it("flags non-kebab leaf names with NAMING_CONVENTION warning", () => {
    const doc = parseDesignMdSpec(BAD_NAMING_DOC);
    const report = lintDesignMd({ doc, sources: new Map() });
    const naming = report.findings.filter((f) => f.code === "NAMING_CONVENTION");
    expect(naming).toHaveLength(1);
    expect(naming[0]!.message).toMatch(/PrimaryColor/);
  });

  it("flags undefined tokens referenced in source files", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const sources = new Map([
      [
        "/fake/file.css",
        ".btn { color: var(--color-primary); padding: var(--spacing-xl); }",
      ],
    ]);
    const report = lintDesignMd({ doc, sources });
    const undefined_ = report.findings.filter((f) => f.code === "UNDEFINED_TOKEN");
    expect(undefined_.length).toBeGreaterThan(0);
    expect(undefined_.some((f) => f.message.includes("spacing.xl"))).toBe(true);
  });

  it("flags defined-but-unused tokens with UNUSED_TOKEN warning", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const sources = new Map([
      ["/fake/file.css", ".x { color: var(--color-primary); }"],
    ]);
    const report = lintDesignMd({ doc, sources });
    const unused = report.findings.filter((f) => f.code === "UNUSED_TOKEN");
    expect(unused.length).toBeGreaterThan(0);
    // typography.h1, radius.sm, shadow.low etc. should all be unused
    expect(unused.some((f) => f.message.includes("typography.h1"))).toBe(true);
  });

  it("surfaces NO_SOURCES warning when source map is empty", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const report = lintDesignMd({ doc, sources: new Map() });
    const noSources = report.findings.filter((f) => f.code === "NO_SOURCES");
    expect(noSources).toHaveLength(1);
  });

  it("counts errors and warnings separately", () => {
    const doc = parseDesignMdSpec(BAD_COLOR_DOC);
    const report = lintDesignMd({ doc, sources: new Map() });
    expect(report.errorCount).toBeGreaterThanOrEqual(1);
    expect(report.warningCount).toBeGreaterThanOrEqual(1); // NO_SOURCES + UNUSED_TOKEN
  });

  it("formatLintReport renders a human-readable summary", () => {
    const doc = parseDesignMdSpec(HAPPY_DOC);
    const report: LintReport = lintDesignMd({ doc, sources: new Map() });
    const out = formatLintReport(report);
    expect(out).toContain("design.md lint:");
    expect(out).toContain("Defined:");
  });

  it("accepts CSS color() and var() function calls as valid", () => {
    const doc = parseDesignMdSpec(`---
tokens:
  color:
    fancy: "color(display-p3 1 0 0)"
    themed: "var(--brand)"
---
`);
    const report = lintDesignMd({ doc, sources: new Map() });
    const colorErrs = report.findings.filter((f) => f.code === "INVALID_COLOR");
    expect(colorErrs).toHaveLength(0);
  });

  it("does not flag color aliases as invalid colors", () => {
    const doc = parseDesignMdSpec(`---
tokens:
  color:
    primary: "#fff"
    secondary: "{color.primary}"
---
`);
    const report = lintDesignMd({ doc, sources: new Map() });
    const colorErrs = report.findings.filter((f) => f.code === "INVALID_COLOR");
    expect(colorErrs).toHaveLength(0);
  });
});

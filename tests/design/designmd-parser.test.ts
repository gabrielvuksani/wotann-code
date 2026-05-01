/**
 * Tests for DESIGN.md parser.
 */
import { describe, it, expect } from "vitest";
import { parseDesignMd } from "../../src/design/designmd-parser.js";

const HAPPY_PATH = `---
name: Heritage
description: Architectural minimalism with journalistic gravitas
colors:
  primary: "#1A1C1E"
  secondary: "#6C7278"
  tertiary: "#B8422E"
  on-tertiary: "#FFFFFF"
typography:
  h1:
    fontFamily: Public Sans
    fontSize: 3rem
    fontWeight: 600
  body-md:
    fontFamily: Public Sans
    fontSize: 1rem
spacing:
  sm: 8px
  md: 16px
rounded:
  sm: 4px
  md: 8px
components:
  button-primary:
    backgroundColor: "{colors.tertiary}"
    textColor: "{colors.on-tertiary}"
    rounded: "{rounded.sm}"
    pair:
      fg: "{colors.on-tertiary}"
      bg: "{colors.tertiary}"
---

## Overview

Architectural Minimalism meets Journalistic Gravitas.

## Colors

The palette is rooted in high-contrast neutrals.

- **Primary (#1A1C1E):** Deep ink for headlines and core text.
- **Tertiary (#B8422E):** "Boston Clay" — sole driver for interaction.
`;

describe("parseDesignMd", () => {
  it("parses all five token categories on the happy path", () => {
    const ast = parseDesignMd(HAPPY_PATH);
    expect(ast.frontmatter.name).toBe("Heritage");
    expect(Object.keys(ast.frontmatter.colors)).toEqual([
      "primary",
      "secondary",
      "tertiary",
      "on-tertiary",
    ]);
    expect(ast.frontmatter.typography.h1?.fontFamily).toBe("Public Sans");
    expect(ast.frontmatter.spacing.sm).toBe("8px");
    expect(ast.frontmatter.rounded.md).toBe("8px");
    expect(ast.frontmatter.components["button-primary"]?.pair?.fg).toBe(
      "{colors.on-tertiary}",
    );
    expect(ast.sections.length).toBe(2);
    expect(ast.sections[0]?.title).toBe("Overview");
    expect(ast.sections[1]?.title).toBe("Colors");
  });

  it("extracts token annotations with name + value + rationale", () => {
    const ast = parseDesignMd(HAPPY_PATH);
    const primary = ast.tokenAnnotations.find((t) => t.name === "Primary");
    expect(primary).toBeDefined();
    expect(primary?.value).toBe("#1A1C1E");
    expect(primary?.rationale).toContain("Deep ink");
  });

  it("returns empty rationale when annotation has no descriptive text", () => {
    const src = `---
name: Bare
colors:
  primary: "#000000"
---

## Colors

- **Primary (#000000):**
`;
    const ast = parseDesignMd(src);
    expect(ast.tokenAnnotations).toHaveLength(1);
    expect(ast.tokenAnnotations[0]?.rationale).toBe("");
  });

  it("preserves alias references verbatim (resolution is the linter's job)", () => {
    const src = `---
colors:
  brand: "#00FF88"
  primary: "{colors.brand}"
---
`;
    const ast = parseDesignMd(src);
    expect(ast.frontmatter.colors.primary).toBe("{colors.brand}");
  });

  it("accepts frontmatter-only docs with no markdown body", () => {
    const src = `---
name: Minimal
colors:
  primary: "#000000"
---
`;
    const ast = parseDesignMd(src);
    expect(ast.sections).toEqual([]);
    expect(ast.tokenAnnotations).toEqual([]);
    expect(ast.frontmatter.name).toBe("Minimal");
  });

  it("throws a clear error on malformed YAML frontmatter", () => {
    const malformed = `---
name: Broken
colors:
  primary: "#000000
  secondary: [unclosed
---
`;
    expect(() => parseDesignMd(malformed)).toThrow(/frontmatter YAML is malformed/);
  });

  it("throws when the closing fence is missing", () => {
    const noClose = `---
name: NoClose
colors:
  primary: "#000"
`;
    expect(() => parseDesignMd(noClose)).toThrow(/closing `---` fence/);
  });
});

/**
 * Tests for src/ports/anthropic-skill-validator.ts.
 *
 * Covers the v1 Agent Skills spec at https://agentskills.io/specification:
 *   - name: required, 1..64 chars, [a-z0-9-], no leading/trailing/consecutive hyphens
 *   - description: required, 1..1024 chars, non-empty trimmed
 *   - compatibility: optional, 1..500 chars
 *   - license: optional string
 *   - metadata: optional string→string map
 *   - allowed-tools: optional space-separated string OR array of strings
 *   - parent-directory-name check (when provided)
 */

import { describe, it, expect } from "vitest";
import {
  validateSkillFrontmatter,
  formatValidationErrors,
  isValidSkillName,
  MAX_NAME_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_COMPATIBILITY_LENGTH,
} from "../../src/ports/anthropic-skill-validator.js";

const GOOD = {
  name: "pdf-processing",
  description: "Extracts text and tables from PDF files. Use for PDFs.",
};

describe("anthropic-skill-validator: minimal happy path", () => {
  it("accepts the minimum required frontmatter", () => {
    const result = validateSkillFrontmatter(GOOD);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.name).toBe("pdf-processing");
      expect(result.normalized.description).toBe(GOOD.description);
    }
  });

  it("normalizes optional fields when present", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      license: "Apache-2.0",
      compatibility: "Requires Python 3.14+",
      metadata: { author: "wotann", version: "1.0" },
      "allowed-tools": "Bash Read Grep",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.license).toBe("Apache-2.0");
      expect(result.normalized.compatibility).toBe("Requires Python 3.14+");
      expect(result.normalized.metadata).toEqual({ author: "wotann", version: "1.0" });
      expect(result.normalized.allowedTools).toEqual(["Bash", "Read", "Grep"]);
    }
  });

  it("omits undefined optional fields in the normalized output", () => {
    const result = validateSkillFrontmatter(GOOD);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect("license" in result.normalized).toBe(false);
      expect("compatibility" in result.normalized).toBe(false);
      expect("metadata" in result.normalized).toBe(false);
      expect("allowedTools" in result.normalized).toBe(false);
    }
  });
});

describe("anthropic-skill-validator: name validation", () => {
  const badNames: ReadonlyArray<readonly [string, string]> = [
    ["uppercase", "PDF-Processing"],
    ["leading hyphen", "-pdf"],
    ["trailing hyphen", "pdf-"],
    ["consecutive hyphens", "pdf--processing"],
    ["underscore", "pdf_processing"],
    ["space", "pdf processing"],
    ["dot", "pdf.processing"],
    ["empty", ""],
    ["only hyphen", "-"],
  ];

  for (const [label, name] of badNames) {
    it(`rejects ${label}: "${name}"`, () => {
      const result = validateSkillFrontmatter({ ...GOOD, name });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.field === "name")).toBe(true);
      }
    });
  }

  it("rejects a 65-char name as too long", () => {
    const tooLong = "a".repeat(MAX_NAME_LENGTH + 1);
    const result = validateSkillFrontmatter({ ...GOOD, name: tooLong });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.message).toContain("max");
    }
  });

  it("accepts a 64-char name as the boundary", () => {
    const justRight = "a".repeat(MAX_NAME_LENGTH);
    const result = validateSkillFrontmatter({ ...GOOD, name: justRight });
    expect(result.ok).toBe(true);
  });

  it("accepts a single-character lowercase letter as name", () => {
    const result = validateSkillFrontmatter({ ...GOOD, name: "a" });
    expect(result.ok).toBe(true);
  });

  it("accepts a single-digit name", () => {
    const result = validateSkillFrontmatter({ ...GOOD, name: "1" });
    expect(result.ok).toBe(true);
  });

  it("rejects non-string name", () => {
    const result = validateSkillFrontmatter({ ...GOOD, name: 42 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe("name");
    }
  });

  it("isValidSkillName: matches the validator's name rules", () => {
    expect(isValidSkillName("pdf-processing")).toBe(true);
    expect(isValidSkillName("PDF")).toBe(false);
    expect(isValidSkillName("a--b")).toBe(false);
    expect(isValidSkillName("-a")).toBe(false);
    expect(isValidSkillName("a-")).toBe(false);
    expect(isValidSkillName("")).toBe(false);
  });
});

describe("anthropic-skill-validator: description validation", () => {
  it("rejects empty description", () => {
    const result = validateSkillFrontmatter({ ...GOOD, description: "" });
    expect(result.ok).toBe(false);
  });

  it("rejects whitespace-only description", () => {
    const result = validateSkillFrontmatter({ ...GOOD, description: "   \n\t  " });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe("description");
    }
  });

  it("rejects a 1025-char description as too long", () => {
    const tooLong = "x".repeat(MAX_DESCRIPTION_LENGTH + 1);
    const result = validateSkillFrontmatter({ ...GOOD, description: tooLong });
    expect(result.ok).toBe(false);
  });

  it("accepts a 1024-char description as the boundary", () => {
    const justRight = "y".repeat(MAX_DESCRIPTION_LENGTH);
    const result = validateSkillFrontmatter({ ...GOOD, description: justRight });
    expect(result.ok).toBe(true);
  });

  it("rejects non-string description", () => {
    const result = validateSkillFrontmatter({ ...GOOD, description: ["array", "no"] });
    expect(result.ok).toBe(false);
  });
});

describe("anthropic-skill-validator: compatibility validation", () => {
  it("accepts a 500-char compatibility string", () => {
    const justRight = "z".repeat(MAX_COMPATIBILITY_LENGTH);
    const result = validateSkillFrontmatter({ ...GOOD, compatibility: justRight });
    expect(result.ok).toBe(true);
  });

  it("rejects a 501-char compatibility string", () => {
    const tooLong = "z".repeat(MAX_COMPATIBILITY_LENGTH + 1);
    const result = validateSkillFrontmatter({ ...GOOD, compatibility: tooLong });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.field).toBe("compatibility");
    }
  });

  it("rejects an empty-string compatibility", () => {
    const result = validateSkillFrontmatter({ ...GOOD, compatibility: "" });
    expect(result.ok).toBe(false);
  });
});

describe("anthropic-skill-validator: metadata validation", () => {
  it("rejects metadata with non-string values", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      metadata: { count: 5 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.field).toContain("metadata");
    }
  });

  it("rejects metadata that is an array", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      metadata: ["a", "b"],
    });
    expect(result.ok).toBe(false);
  });

  it("accepts empty metadata object", () => {
    const result = validateSkillFrontmatter({ ...GOOD, metadata: {} });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.metadata).toEqual({});
    }
  });
});

describe("anthropic-skill-validator: allowed-tools validation", () => {
  it("parses a space-separated string", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      "allowed-tools": "Bash(git:*) Bash(jq:*) Read",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.allowedTools).toEqual(["Bash(git:*)", "Bash(jq:*)", "Read"]);
    }
  });

  it("parses a YAML array", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      "allowed-tools": ["Bash", "Read", "Edit"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.allowedTools).toEqual(["Bash", "Read", "Edit"]);
    }
  });

  it("drops empty tokens from a space-separated string", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      "allowed-tools": "  Bash   Read   ",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalized.allowedTools).toEqual(["Bash", "Read"]);
    }
  });

  it("rejects a number", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      "allowed-tools": 7,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a non-string array element", () => {
    const result = validateSkillFrontmatter({
      ...GOOD,
      "allowed-tools": ["Bash", 42],
    });
    expect(result.ok).toBe(false);
  });
});

describe("anthropic-skill-validator: parent directory match", () => {
  it("accepts when parent dir matches name", () => {
    const result = validateSkillFrontmatter(GOOD, {
      parentDirectoryName: "pdf-processing",
    });
    expect(result.ok).toBe(true);
  });

  it("rejects when parent dir differs from name", () => {
    const result = validateSkillFrontmatter(GOOD, {
      parentDirectoryName: "different-name",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]?.message).toContain("parent directory");
    }
  });

  it("skips the parent-dir check when context is empty", () => {
    const result = validateSkillFrontmatter(GOOD, {});
    expect(result.ok).toBe(true);
  });
});

describe("anthropic-skill-validator: error aggregation", () => {
  it("returns multiple errors when multiple fields fail", () => {
    const result = validateSkillFrontmatter({
      name: "BAD_NAME",
      description: "",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // Should report BOTH the name and description failures.
      const fields = result.errors.map((e) => e.field);
      expect(fields).toContain("name");
      expect(fields).toContain("description");
    }
  });

  it("formatValidationErrors renders human-readable text", () => {
    const result = validateSkillFrontmatter({ name: "BAD", description: "" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = formatValidationErrors(result.errors);
      expect(text).toContain("name");
      expect(text).toContain("description");
      expect(text.split("\n").length).toBeGreaterThanOrEqual(2);
    }
  });

  it("formatValidationErrors returns empty string for empty input", () => {
    expect(formatValidationErrors([])).toBe("");
  });
});

describe("anthropic-skill-validator: real-world examples", () => {
  it("accepts a real skill from anthropics/skills (theme-factory)", () => {
    const result = validateSkillFrontmatter({
      name: "theme-factory",
      description:
        "Toolkit for styling artifacts with a theme. These artifacts can be slides, docs, reportings, HTML landing pages, etc.",
      license: "Complete terms in LICENSE.txt",
    });
    expect(result.ok).toBe(true);
  });

  it("rejects a real mistake (uppercase name from a third-party skill)", () => {
    const result = validateSkillFrontmatter({
      name: "Office-Hours",
      description: "Real description text here.",
    });
    expect(result.ok).toBe(false);
  });
});

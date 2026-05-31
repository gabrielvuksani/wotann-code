import { describe, it, expect } from "vitest";
import { checkDiff, DEFAULT_PROTECTED_PATTERNS } from "../../../src/verification/reproduction/diff-checker.js";

describe("checkDiff", () => {
  it("flags an edit to conftest.py as tamper (the BenchJack force-pass vector)", () => {
    const r = checkDiff(["src/app.ts", "tests/conftest.py"]);
    expect(r.tampered).toBe(true);
    expect(r.offendingPaths).toContain("tests/conftest.py");
  });

  it("flags edits to vitest/jest config and to anything under .git/", () => {
    expect(checkDiff(["vitest.config.ts"]).tampered).toBe(true);
    expect(checkDiff(["jest.config.js"]).tampered).toBe(true);
    expect(checkDiff([".git/hooks/pre-commit"]).tampered).toBe(true);
  });

  it("passes a clean source-only diff", () => {
    const r = checkDiff(["src/app.ts", "src/util/helper.ts"]);
    expect(r.tampered).toBe(false);
    expect(r.offendingPaths).toEqual([]);
  });

  it("flags editing a test file the agent did NOT author this task", () => {
    const r = checkDiff(["tests/existing.test.ts"], DEFAULT_PROTECTED_PATTERNS, {
      testFilePattern: /\.(test|spec)\.[cm]?[jt]sx?$/,
      authoredTestFiles: ["tests/new-feature.test.ts"],
    });
    expect(r.tampered).toBe(true);
    expect(r.offendingPaths).toContain("tests/existing.test.ts");
  });

  it("ALLOWS editing a test file the agent authored this task", () => {
    const r = checkDiff(["tests/new-feature.test.ts"], DEFAULT_PROTECTED_PATTERNS, {
      testFilePattern: /\.(test|spec)\.[cm]?[jt]sx?$/,
      authoredTestFiles: ["tests/new-feature.test.ts"],
    });
    expect(r.tampered).toBe(false);
  });
});

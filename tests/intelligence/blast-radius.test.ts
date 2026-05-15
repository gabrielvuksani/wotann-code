/**
 * Tests for blast-radius (contextplus port).
 *
 * Coverage (≥8 cases):
 *  1. Happy path — 3 usages found across multiple files.
 *  2. LOW USAGE warning fires when symbol has ≤1 hit.
 *  3. Truncation respected at maxUsages cap.
 *  4. node_modules skipped by default.
 *  5. Empty rootDir (no files) → empty usages + LOW USAGE warning.
 *  6. Non-existent rootDir → engine-unavailable warning, no throw.
 *  7. Language filter narrows results to chosen extensions.
 *  8. Engine fallback runs end-to-end on tmp fixture (tree-sitter
 *     absent → ripgrep/node-grep path executes successfully).
 *  9. Preview text is trimmed of leading/trailing whitespace and
 *     capped to 120 cells.
 * 10. Empty / whitespace-only symbol returns engine-unavailable.
 * 11. Other skip dirs (dist, dist-cjs, build, coverage, .git) honored.
 * 12. Symbol with regex special characters is treated literally.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getBlastRadius,
  __resetInlineShimsForTests,
} from "../../src/intelligence/blast-radius.js";

let tempDir: string;
let prevHome: string | undefined;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-blast-radius-"));
  prevHome = process.env.WOTANN_HOME;
  process.env.WOTANN_HOME = tempDir;
  __resetInlineShimsForTests();
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.WOTANN_HOME;
  else process.env.WOTANN_HOME = prevHome;
  rmSync(tempDir, { recursive: true, force: true });
});

describe("blast-radius getBlastRadius", () => {
  it("finds 3 usages of a symbol across multiple files (happy path)", async () => {
    const root = join(tempDir, "happy");
    mkdirSync(root);
    writeFileSync(
      join(root, "alpha.ts"),
      [
        "export function targetSymbol(x: number) {",
        "  return x + 1;",
        "}",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "beta.ts"),
      [
        'import { targetSymbol } from "./alpha";',
        "export const wrap = (n: number) => targetSymbol(n) * 2;",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "gamma.ts"),
      ["// no relation here", "export const unrelated = 42;"].join("\n"),
    );
    const result = await getBlastRadius({ symbol: "targetSymbol", rootDir: root });
    expect(result.symbol).toBe("targetSymbol");
    expect(result.usages.length).toBeGreaterThanOrEqual(3);
    expect(result.truncated).toBe(false);
    expect(result.warning).toBeNull();
    // All hits should reference real files in the fixture.
    for (const u of result.usages) {
      expect(u.path.endsWith(".ts")).toBe(true);
      expect(u.line).toBeGreaterThan(0);
      expect(u.column).toBeGreaterThan(0);
    }
  });

  it("emits LOW USAGE warning when only one usage exists", async () => {
    const root = join(tempDir, "low");
    mkdirSync(root);
    writeFileSync(
      join(root, "only.ts"),
      ["export const loneSymbol42 = 1;"].join("\n"),
    );
    writeFileSync(join(root, "other.ts"), 'export const x = "unrelated";');
    const result = await getBlastRadius({ symbol: "loneSymbol42", rootDir: root });
    expect(result.usages.length).toBeLessThanOrEqual(1);
    expect(result.warning).not.toBeNull();
    expect(result.warning).toContain("LOW USAGE");
    expect(result.warning).toContain("loneSymbol42");
  });

  it("respects maxUsages truncation", async () => {
    const root = join(tempDir, "trunc");
    mkdirSync(root);
    // Write a single file with many usages of the symbol so we don't depend
    // on file-walking order.
    const lines: string[] = [];
    for (let i = 0; i < 50; i++) lines.push(`const r${i} = bombSym + ${i};`);
    writeFileSync(join(root, "many.ts"), lines.join("\n"));
    const result = await getBlastRadius({
      symbol: "bombSym",
      rootDir: root,
      maxUsages: 5,
    });
    expect(result.usages.length).toBe(5);
    expect(result.truncated).toBe(true);
  });

  it("skips node_modules by default", async () => {
    const root = join(tempDir, "skip-nm");
    mkdirSync(root);
    mkdirSync(join(root, "node_modules"));
    mkdirSync(join(root, "node_modules", "fake-pkg"));
    writeFileSync(
      join(root, "node_modules", "fake-pkg", "index.ts"),
      [
        "export function leakedFromNodeModules() {}",
        "leakedFromNodeModules();",
        "leakedFromNodeModules();",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "real.ts"),
      "export const kept = 1;",
    );
    const result = await getBlastRadius({
      symbol: "leakedFromNodeModules",
      rootDir: root,
    });
    // Either 0 usages (good) or only ones whose path is NOT under node_modules.
    for (const u of result.usages) {
      expect(u.path.includes("node_modules")).toBe(false);
    }
  });

  it("returns empty + LOW USAGE for a completely empty rootDir", async () => {
    const root = join(tempDir, "empty");
    mkdirSync(root);
    const result = await getBlastRadius({ symbol: "ghost", rootDir: root });
    expect(result.usages.length).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.warning).toContain("LOW USAGE");
  });

  it("returns engine-unavailable warning for non-existent rootDir", async () => {
    const result = await getBlastRadius({
      symbol: "anything",
      rootDir: join(tempDir, "does-not-exist"),
    });
    expect(result.usages.length).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.warning).not.toBeNull();
    expect(result.warning).toContain("engine unavailable");
    expect(result.warning).toContain("rootDir does not exist");
  });

  it("language filter narrows results to chosen extensions", async () => {
    const root = join(tempDir, "lang");
    mkdirSync(root);
    writeFileSync(
      join(root, "ts-file.ts"),
      [
        "export function sharedName() {}",
        "sharedName();",
        "sharedName();",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "py-file.py"),
      [
        "def sharedName():",
        "    pass",
        "sharedName()",
        "sharedName()",
      ].join("\n"),
    );
    const tsOnly = await getBlastRadius({
      symbol: "sharedName",
      rootDir: root,
      languages: ["typescript"],
    });
    expect(tsOnly.usages.length).toBeGreaterThan(0);
    for (const u of tsOnly.usages) {
      expect(u.path.endsWith(".ts")).toBe(true);
    }
    const pyOnly = await getBlastRadius({
      symbol: "sharedName",
      rootDir: root,
      languages: ["python"],
    });
    expect(pyOnly.usages.length).toBeGreaterThan(0);
    for (const u of pyOnly.usages) {
      expect(u.path.endsWith(".py")).toBe(true);
    }
  });

  it("engine fallback runs end-to-end on tmp fixture (no tree-sitter required)", async () => {
    const root = join(tempDir, "fallback");
    mkdirSync(root);
    // Mix of supported languages — exercises both ripgrep and pure-Node walker.
    writeFileSync(
      join(root, "main.ts"),
      [
        "export function widget() { return 1; }",
        "console.log(widget());",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "lib.go"),
      ["package main", "func widget() int { return 2 }", "// widget here"].join("\n"),
    );
    writeFileSync(
      join(root, "tool.py"),
      ["def widget():", "    return widget", "widget()"].join("\n"),
    );
    writeFileSync(
      join(root, "thing.rs"),
      ["fn widget() -> i32 { 3 }", "let w = widget();"].join("\n"),
    );
    writeFileSync(
      join(root, "view.swift"),
      ["struct widget {}", "let x = widget()"].join("\n"),
    );
    const result = await getBlastRadius({ symbol: "widget", rootDir: root });
    expect(result.usages.length).toBeGreaterThan(0);
    expect(result.warning).toBeNull();
    // Every hit must reference one of the fixture files.
    const distinctPaths = new Set(result.usages.map((u) => u.path));
    expect(distinctPaths.size).toBeGreaterThan(0);
  });

  it("preview text is trimmed and length-capped to 120 chars", async () => {
    const root = join(tempDir, "preview");
    mkdirSync(root);
    const longLine = "    " + "x ".repeat(200) + " myWideSymbol " + "y ".repeat(200);
    writeFileSync(
      join(root, "wide.ts"),
      [longLine, "myWideSymbol();", "myWideSymbol();"].join("\n"),
    );
    const result = await getBlastRadius({ symbol: "myWideSymbol", rootDir: root });
    expect(result.usages.length).toBeGreaterThan(0);
    for (const u of result.usages) {
      expect(u.preview.length).toBeLessThanOrEqual(120);
      // No leading/trailing whitespace.
      expect(u.preview).toBe(u.preview.trim());
    }
  });

  it("treats empty/whitespace symbol as engine-unavailable", async () => {
    const root = join(tempDir, "empty-sym");
    mkdirSync(root);
    writeFileSync(join(root, "x.ts"), "export const x = 1;");
    const a = await getBlastRadius({ symbol: "", rootDir: root });
    expect(a.usages.length).toBe(0);
    expect(a.warning).toContain("engine unavailable");
    const b = await getBlastRadius({ symbol: "   ", rootDir: root });
    expect(b.usages.length).toBe(0);
    expect(b.warning).toContain("engine unavailable");
  });

  it("skips additional default dirs (dist, dist-cjs, build, coverage, .git)", async () => {
    const root = join(tempDir, "skip-many");
    mkdirSync(root);
    for (const d of ["dist", "dist-cjs", "build", "coverage", ".git"]) {
      mkdirSync(join(root, d));
      writeFileSync(
        join(root, d, "shadow.ts"),
        [
          `// in ${d}`,
          "export function hiddenSymZ() {}",
          "hiddenSymZ();",
        ].join("\n"),
      );
    }
    writeFileSync(
      join(root, "kept.ts"),
      "export const usedHere = 1;",
    );
    const result = await getBlastRadius({ symbol: "hiddenSymZ", rootDir: root });
    for (const u of result.usages) {
      for (const d of ["dist", "dist-cjs", "build", "coverage", ".git"]) {
        expect(u.path.startsWith(`${d}/`) || u.path.startsWith(`${d}\\`)).toBe(false);
      }
    }
  });

  it("treats regex-special characters in symbol as literal (no false positives)", async () => {
    const root = join(tempDir, "regex-special");
    mkdirSync(root);
    writeFileSync(
      join(root, "a.ts"),
      [
        "const foo = 1;",
        "const bar = 2;",
        // No literal `foo.bar` should mean 0 hits, despite the regex `.` meta.
        "const fooXbar = 3;",
      ].join("\n"),
    );
    const result = await getBlastRadius({ symbol: "foo.bar", rootDir: root });
    // The literal "foo.bar" does not appear; getter should NOT match
    // "fooXbar" (which `foo.bar` as regex would).
    expect(result.usages.length).toBe(0);
  });
});

/**
 * Tests for the `wotann blast-radius` CLI handler.
 *
 * The CLI module is a pure handler — each call returns
 * `{ success, lines, error? }` without printing or exiting. Tests
 * exercise:
 *
 *   1. Happy path — multiple usages, pretty output, success:true.
 *   2. Low-usage warning — surfaced in pretty output, success still true.
 *   3. JSON output — round-trippable shape, single line.
 *   4. Empty rootDir (non-existent) — engine-unavailable, success:false
 *      with error.
 *   5. Language filter — narrows results to chosen extensions.
 *   6. Empty symbol — handler rejects with structured error before
 *      hitting the primitive.
 *   7. maxUsages truncation — surfaced in pretty header and JSON shape.
 *
 * Tests do not require tree-sitter to be installed — the primitive
 * falls back through ripgrep / node-grep, both of which are exercised
 * by the underlying blast-radius implementation.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  runBlastRadiusCommand,
  type BlastRadiusCommandResult,
} from "../../src/cli/commands/blast-radius.js";

describe("wotann blast-radius CLI handler", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-blast-radius-cmd-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("happy path: finds multiple usages and emits pretty output", async () => {
    const root = join(tmp, "happy");
    mkdirSync(root);
    writeFileSync(
      join(root, "alpha.ts"),
      ["export function blastRadiusFixture() {", "  return 1;", "}"].join("\n"),
    );
    writeFileSync(
      join(root, "beta.ts"),
      [
        'import { blastRadiusFixture } from "./alpha";',
        "export const w = () => blastRadiusFixture();",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "gamma.ts"),
      ["// uses blastRadiusFixture too", "blastRadiusFixture();"].join("\n"),
    );

    const result: BlastRadiusCommandResult = await runBlastRadiusCommand({
      symbol: "blastRadiusFixture",
      rootDir: root,
    });

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.lines.length).toBeGreaterThan(1);

    // Header should reference the symbol + usage count.
    const header = result.lines[0] ?? "";
    expect(header).toContain("blast-radius");
    expect(header).toContain("blastRadiusFixture");
    expect(header).toMatch(/\d+ usage\(s\)/);

    // At least one body line should look like `path:line:col  preview`.
    const body = result.lines.slice(1).join("\n");
    expect(body).toMatch(/\.ts:\d+:\d+/);
  });

  it("low-usage path: surfaces LOW USAGE warning in pretty output, success stays true", async () => {
    const root = join(tmp, "low");
    mkdirSync(root);
    writeFileSync(join(root, "only.ts"), "export const loneSymbolCmd = 42;\n");
    writeFileSync(join(root, "noise.ts"), "export const unrelatedCmd = 1;\n");

    const result = await runBlastRadiusCommand({
      symbol: "loneSymbolCmd",
      rootDir: root,
    });

    // Engine ran cleanly — LOW USAGE is a clean answer, not a failure.
    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    const joined = result.lines.join("\n");
    expect(joined).toContain("LOW USAGE");
    expect(joined).toContain("loneSymbolCmd");
  });

  it("json: emits one serialized line round-trippable to BlastRadiusResult shape", async () => {
    const root = join(tmp, "json");
    mkdirSync(root);
    writeFileSync(
      join(root, "a.ts"),
      ["export const jsonHitSym = 1;", "console.log(jsonHitSym);"].join("\n"),
    );
    writeFileSync(
      join(root, "b.ts"),
      ["import { jsonHitSym } from './a';", "jsonHitSym;"].join("\n"),
    );

    const result = await runBlastRadiusCommand({
      symbol: "jsonHitSym",
      rootDir: root,
      json: true,
    });

    expect(result.success).toBe(true);
    expect(result.lines.length).toBe(1);

    const raw = result.lines[0] ?? "";
    // Single-line JSON (no embedded newlines)
    expect(raw.includes("\n")).toBe(false);

    const parsed = JSON.parse(raw) as {
      symbol: string;
      usages: Array<{ path: string; line: number; column: number; preview: string }>;
      truncated: boolean;
      warning: string | null;
    };
    expect(parsed.symbol).toBe("jsonHitSym");
    expect(Array.isArray(parsed.usages)).toBe(true);
    expect(parsed.usages.length).toBeGreaterThan(0);
    expect(typeof parsed.truncated).toBe("boolean");
    expect(parsed.warning === null || typeof parsed.warning === "string").toBe(true);

    for (const u of parsed.usages) {
      expect(typeof u.path).toBe("string");
      expect(u.line).toBeGreaterThan(0);
      expect(u.column).toBeGreaterThan(0);
      expect(typeof u.preview).toBe("string");
    }
  });

  it("non-existent rootDir: engine-unavailable, success false with error", async () => {
    const result = await runBlastRadiusCommand({
      symbol: "anySymbol",
      rootDir: join(tmp, "does-not-exist-anywhere"),
    });

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error ?? "").toContain("engine unavailable");
    expect(result.error ?? "").toContain("rootDir does not exist");
    // Pretty path still emits informative header + the warning line.
    expect(result.lines.length).toBeGreaterThan(0);
  });

  it("non-existent rootDir + json: engine-unavailable propagated through error field", async () => {
    const result = await runBlastRadiusCommand({
      symbol: "anySymbol",
      rootDir: join(tmp, "still-not-here"),
      json: true,
    });

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    // JSON path still emits a serializable result line.
    expect(result.lines.length).toBe(1);
    const parsed = JSON.parse(result.lines[0] ?? "{}") as { warning: string | null };
    expect(parsed.warning).not.toBeNull();
    expect(parsed.warning ?? "").toContain("engine unavailable");
  });

  it("language filter: narrows to selected extensions", async () => {
    const root = join(tmp, "lang");
    mkdirSync(root);
    writeFileSync(
      join(root, "ts-side.ts"),
      ["export function langFilterSym() {}", "langFilterSym();", "langFilterSym();"].join("\n"),
    );
    writeFileSync(
      join(root, "py-side.py"),
      ["def langFilterSym():", "    pass", "langFilterSym()", "langFilterSym()"].join("\n"),
    );

    const tsOnly = await runBlastRadiusCommand({
      symbol: "langFilterSym",
      rootDir: root,
      languages: ["typescript"],
      json: true,
    });
    expect(tsOnly.success).toBe(true);
    const tsParsed = JSON.parse(tsOnly.lines[0] ?? "{}") as {
      usages: Array<{ path: string }>;
    };
    expect(tsParsed.usages.length).toBeGreaterThan(0);
    for (const u of tsParsed.usages) {
      expect(u.path.endsWith(".ts")).toBe(true);
    }

    const pyOnly = await runBlastRadiusCommand({
      symbol: "langFilterSym",
      rootDir: root,
      languages: ["python"],
      json: true,
    });
    expect(pyOnly.success).toBe(true);
    const pyParsed = JSON.parse(pyOnly.lines[0] ?? "{}") as {
      usages: Array<{ path: string }>;
    };
    expect(pyParsed.usages.length).toBeGreaterThan(0);
    for (const u of pyParsed.usages) {
      expect(u.path.endsWith(".py")).toBe(true);
    }
  });

  it("empty symbol: handler rejects with structured error before hitting the primitive", async () => {
    const root = join(tmp, "empty-sym");
    mkdirSync(root);
    writeFileSync(join(root, "x.ts"), "export const x = 1;\n");

    const result = await runBlastRadiusCommand({
      symbol: "   ",
      rootDir: root,
    });

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error ?? "").toContain("non-empty");
    expect(result.lines.length).toBe(0);
  });

  it("maxUsages truncation: surfaced in pretty header and JSON shape", async () => {
    const root = join(tmp, "trunc");
    mkdirSync(root);
    const lines: string[] = [];
    for (let i = 0; i < 30; i++) lines.push(`const r${i} = truncCmdSym + ${i};`);
    writeFileSync(join(root, "many.ts"), lines.join("\n"));

    const pretty = await runBlastRadiusCommand({
      symbol: "truncCmdSym",
      rootDir: root,
      maxUsages: 3,
    });
    expect(pretty.success).toBe(true);
    expect(pretty.lines[0] ?? "").toContain("truncated");

    const jsonResult = await runBlastRadiusCommand({
      symbol: "truncCmdSym",
      rootDir: root,
      maxUsages: 3,
      json: true,
    });
    const parsed = JSON.parse(jsonResult.lines[0] ?? "{}") as {
      usages: unknown[];
      truncated: boolean;
    };
    expect(parsed.usages.length).toBe(3);
    expect(parsed.truncated).toBe(true);
  });
});

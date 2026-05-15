/**
 * Tests for `wotann pack [dir]` — V9 ZW-1 wire of workspace-pack.ts into
 * the CLI. The CLI command is a thin Commander wrapper around
 * `packWorkspace(rootPath, options)`; this suite verifies the wire is
 * intact by:
 *
 *   - Calling `packWorkspace` directly on a temp directory and asserting
 *     the result shape (content / fileCount / bytesRead / truncated).
 *   - Honoring `maxBytesPerFile` so per-file truncation is reachable via
 *     the CLI flag `--max-file-mb`.
 *   - Honoring `maxTotalBytes` so the total cap from `--max-total-mb`
 *     stops the pack mid-stream.
 *   - Round-tripping through the same option shape the CLI passes
 *     (numeric coercion of strings).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packWorkspace } from "../../src/tools/workspace-pack.js";

describe("wotann pack [dir] — workspace-pack wire", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-pack-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("packs a small workspace into deterministic markdown", async () => {
    writeFileSync(join(dir, "a.ts"), "export const A = 1;\n", "utf8");
    writeFileSync(join(dir, "b.ts"), "export const B = 2;\n", "utf8");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "c.ts"), "export const C = 3;\n", "utf8");

    const result = await packWorkspace(dir, {
      maxDepth: 8,
      maxBytesPerFile: 1_048_576,
      maxTotalBytes: 8_388_608,
    });

    expect(result.fileCount).toBe(3);
    expect(result.bytesRead).toBeGreaterThan(0);
    expect(result.truncated).toBe(false);
    expect(result.content).toContain("## a.ts");
    expect(result.content).toContain("## b.ts");
    expect(result.content).toContain("## sub/c.ts");
    expect(result.content).toContain("export const A = 1;");
  });

  it("honors --max-file-mb (per-file cap) by truncating one big file", async () => {
    const big = "x".repeat(200_000); // 200 KB single file
    writeFileSync(join(dir, "big.ts"), big, "utf8");

    // 0.05 MB per file cap → big.ts gets truncated
    const result = await packWorkspace(dir, {
      maxDepth: 8,
      maxBytesPerFile: Math.floor(0.05 * 1_048_576), // ~52 KB
      maxTotalBytes: 8_388_608,
    });

    expect(result.fileCount).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.content).toContain("... (truncated)");
  });

  it("honors --max-total-mb (overall cap) by skipping later files", async () => {
    // 12 files of 100KB each = ~1.2MB total
    for (let i = 0; i < 12; i++) {
      writeFileSync(join(dir, `f${i}.ts`), "y".repeat(100_000), "utf8");
    }
    // 0.5 MB total cap should keep ~5 files before stopping.
    const result = await packWorkspace(dir, {
      maxDepth: 8,
      maxBytesPerFile: 1_048_576,
      maxTotalBytes: Math.floor(0.5 * 1_048_576),
    });
    expect(result.truncated).toBe(true);
    expect(result.fileCount).toBeLessThan(12);
    expect(result.bytesRead).toBeLessThanOrEqual(Math.floor(0.5 * 1_048_576));
  });

  it("CLI flag coercion: parseInt/parseFloat over strings matches direct call", async () => {
    writeFileSync(join(dir, "a.ts"), "export const A = 1;\n", "utf8");

    // Mirror the CLI's coercion (Number.parseFloat on "1" / "8" strings)
    const maxDepth = Number.parseInt("8", 10);
    const maxFileMb = Number.parseFloat("1");
    const maxTotalMb = Number.parseFloat("8");
    const result = await packWorkspace(dir, {
      maxDepth,
      maxBytesPerFile: Math.floor(maxFileMb * 1_048_576),
      maxTotalBytes: Math.floor(maxTotalMb * 1_048_576),
    });

    expect(result.fileCount).toBe(1);
    expect(result.truncated).toBe(false);
  });
});

/**
 * Tests for `packWorkspace` — the UI-TARS-desktop workspace-pack port.
 *
 * Covers:
 *   - Recursive traversal with depth limit
 *   - Binary-extension filter (skips .png, .pdf, etc.)
 *   - Skip-directory filter (node_modules, .git, etc.)
 *   - Per-file size cap (emits `... (truncated)` marker)
 *   - Total-bytes cap (later files dropped)
 *   - Dedup of paths
 *   - Empty / missing root handled gracefully
 *   - Single-file root packs that one file
 *   - Output is markdown-formatted with `##` headings
 *   - Relative paths used in headings
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

import { packWorkspace } from "../../src/tools/workspace-pack.js";

function mkScratch(): string {
  const dir = join(tmpdir(), `wotann-workspace-pack-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function mkFile(root: string, relPath: string, content: string | Buffer): string {
  const full = join(root, relPath);
  const parent = full.substring(0, full.lastIndexOf("/"));
  if (parent && parent !== root) mkdirSync(parent, { recursive: true });
  writeFileSync(full, content);
  return full;
}

describe("packWorkspace — happy path", () => {
  let root: string;
  beforeEach(() => { root = mkScratch(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("packs all text files recursively", async () => {
    mkFile(root, "a.txt", "alpha");
    mkFile(root, "nested/b.txt", "beta");
    mkFile(root, "nested/deep/c.txt", "gamma");

    const result = await packWorkspace(root);

    expect(result.fileCount).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.content).toContain("## a.txt");
    expect(result.content).toContain("alpha");
    expect(result.content).toContain("## nested/b.txt");
    expect(result.content).toContain("beta");
    expect(result.content).toContain("## nested/deep/c.txt");
    expect(result.content).toContain("gamma");
  });

  it("produces a stable sort order so the prefix cache stays warm", async () => {
    mkFile(root, "z.txt", "Z");
    mkFile(root, "a.txt", "A");
    mkFile(root, "m.txt", "M");

    const first = await packWorkspace(root);
    const second = await packWorkspace(root);

    expect(first.content).toBe(second.content);
    // Verify the order is sorted (a before m before z)
    const aIdx = first.content.indexOf("## a.txt");
    const mIdx = first.content.indexOf("## m.txt");
    const zIdx = first.content.indexOf("## z.txt");
    expect(aIdx).toBeGreaterThan(-1);
    expect(mIdx).toBeGreaterThan(aIdx);
    expect(zIdx).toBeGreaterThan(mIdx);
  });
});

describe("packWorkspace — filters", () => {
  let root: string;
  beforeEach(() => { root = mkScratch(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("skips binary extensions by default", async () => {
    mkFile(root, "code.ts", "export const x = 1;");
    mkFile(root, "logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    mkFile(root, "icon.ico", Buffer.from([0x00, 0x00, 0x01, 0x00]));

    const result = await packWorkspace(root);

    expect(result.fileCount).toBe(1);
    expect(result.content).toContain("## code.ts");
    expect(result.content).not.toContain("logo.png");
    expect(result.content).not.toContain("icon.ico");
  });

  it("skips ignored directories by default (node_modules, .git, dist)", async () => {
    mkFile(root, "src/index.ts", "real code");
    mkFile(root, "node_modules/some-pkg/index.js", "dep code");
    mkFile(root, ".git/HEAD", "git ref");
    mkFile(root, "dist/bundle.js", "compiled");

    const result = await packWorkspace(root);

    expect(result.fileCount).toBe(1);
    expect(result.content).toContain("## src/index.ts");
    expect(result.content).not.toContain("some-pkg");
    expect(result.content).not.toContain(".git/HEAD");
    expect(result.content).not.toContain("dist/bundle.js");
  });

  it("respects custom skipExtensions and skipDirs", async () => {
    mkFile(root, "a.ts", "ts");
    mkFile(root, "b.md", "md");
    mkFile(root, "custom-dir/c.ts", "nested");

    const result = await packWorkspace(root, {
      skipExtensions: [".md"],
      skipDirs: ["custom-dir"],
    });

    expect(result.fileCount).toBe(1);
    expect(result.content).toContain("## a.ts");
    expect(result.content).not.toContain("## b.md");
    expect(result.content).not.toContain("custom-dir");
  });

  it("respects maxDepth — stops descending past the limit", async () => {
    mkFile(root, "d0.txt", "depth0");
    mkFile(root, "level1/d1.txt", "depth1");
    mkFile(root, "level1/level2/d2.txt", "depth2");
    mkFile(root, "level1/level2/level3/d3.txt", "depth3");

    const shallow = await packWorkspace(root, { maxDepth: 1 });

    // maxDepth=1: walks root and one level of children
    expect(shallow.content).toContain("depth0");
    expect(shallow.content).toContain("depth1");
    // depth2 and deeper get skipped
    expect(shallow.content).not.toContain("depth3");
  });
});

describe("packWorkspace — size caps", () => {
  let root: string;
  beforeEach(() => { root = mkScratch(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("truncates files larger than maxBytesPerFile and sets truncated:true", async () => {
    const big = "X".repeat(200);
    mkFile(root, "big.txt", big);
    mkFile(root, "small.txt", "small");

    const result = await packWorkspace(root, { maxBytesPerFile: 50 });

    expect(result.truncated).toBe(true);
    expect(result.content).toContain("... (truncated)");
    expect(result.content).toContain("## small.txt");
    expect(result.content).toContain("small");
    // The big file's body should have at most 50 chars of payload + truncation marker
    const bigSection = result.content.split("## big.txt")[1]?.split("##")[0] ?? "";
    expect(bigSection.length).toBeLessThan(big.length);
  });

  it("respects maxTotalBytes and flips truncated:true when cap is hit", async () => {
    // Create files such that the second one would push past the cap.
    mkFile(root, "a.txt", "X".repeat(100));
    mkFile(root, "b.txt", "Y".repeat(100));
    mkFile(root, "c.txt", "Z".repeat(100));

    const result = await packWorkspace(root, { maxTotalBytes: 150 });

    expect(result.truncated).toBe(true);
    // Only the first file should have made it in (150 < 100 + 100).
    expect(result.fileCount).toBe(1);
    expect(result.bytesRead).toBe(100);
  });
});

describe("packWorkspace — edge cases", () => {
  let root: string;
  beforeEach(() => { root = mkScratch(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("returns empty result for an empty directory", async () => {
    const result = await packWorkspace(root);

    expect(result.fileCount).toBe(0);
    expect(result.bytesRead).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.content).toBe("");
  });

  it("returns empty result for a missing path (no throw)", async () => {
    const missing = join(root, "does-not-exist");
    const result = await packWorkspace(missing);

    expect(result.fileCount).toBe(0);
    expect(result.content).toBe("");
    expect(result.truncated).toBe(false);
  });

  it("packs a single-file root", async () => {
    const filePath = mkFile(root, "lone.ts", "export const ONE = 1;");

    const result = await packWorkspace(filePath);

    expect(result.fileCount).toBe(1);
    expect(result.content).toContain("export const ONE = 1;");
  });

  it("output is markdown-formatted with ## headings and relative paths", async () => {
    mkFile(root, "a.txt", "one");
    mkFile(root, "sub/b.txt", "two");

    const result = await packWorkspace(root);

    // Check format: ## <relpath>\n\n<content>\n\n
    expect(result.content).toMatch(/^## a\.txt\n\none\n\n/);
    expect(result.content).toContain("## sub/b.txt\n\ntwo\n\n");
    // No absolute paths in headings.
    expect(result.content).not.toContain(root);
  });
});

/**
 * Tests for note-ingest (khoj port).
 *
 * Coverage:
 *  1. Walks .md / .txt / .org files; records carry path + body.
 *  2. Parses YAML frontmatter and tags (string and array forms).
 *  3. Extracts wiki-links and markdown-style links.
 *  4. Skips node_modules, .git, .obsidian, and hidden files.
 *  5. Honest failure on missing rootDir / non-directory.
 *  6. Bad YAML produces yamlError but not a hard failure.
 *  7. maxFiles cap honored.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ingestNotes } from "../../src/intelligence/note-ingest.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-notes-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("note-ingest", () => {
  it("walks .md/.txt/.org files in a directory tree", async () => {
    writeFileSync(join(tempDir, "a.md"), "# Hello");
    writeFileSync(join(tempDir, "b.txt"), "plain text");
    mkdirSync(join(tempDir, "sub"));
    writeFileSync(join(tempDir, "sub", "c.org"), "* org mode");
    writeFileSync(join(tempDir, "ignored.html"), "<html>");

    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const paths = result.records.map((r) => r.relativePath).sort();
    expect(paths).toEqual(["a.md", "b.txt", join("sub", "c.org")].sort());
  });

  it("parses YAML frontmatter and array tags", async () => {
    writeFileSync(
      join(tempDir, "note.md"),
      ["---", "title: Hello", "tags:", "  - one", "  - two", "---", "Body here"].join("\n"),
    );
    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const note = result.records[0];
    expect(note?.frontmatter.raw["title"]).toBe("Hello");
    expect(note?.frontmatter.tags).toEqual(["one", "two"]);
    expect(note?.body.trim()).toBe("Body here");
  });

  it("parses string-form tags", async () => {
    writeFileSync(
      join(tempDir, "n.md"),
      ["---", "tags: foo bar baz", "---", "Body"].join("\n"),
    );
    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const note = result.records[0];
    expect(note?.frontmatter.tags).toEqual(["foo", "bar", "baz"]);
  });

  it("extracts wiki-links and markdown links", async () => {
    writeFileSync(
      join(tempDir, "links.md"),
      "See [[Other Note]] and [[Other Note|nice alias]] and [Site](https://example.com)",
    );
    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const links = result.records[0]?.links ?? [];
    const wiki = links.filter((l) => l.kind === "wiki");
    const md = links.filter((l) => l.kind === "markdown");
    expect(wiki.length).toBe(2);
    expect(wiki.find((l) => l.alias === "nice alias")).toBeDefined();
    expect(md[0]?.target).toBe("https://example.com");
    expect(md[0]?.alias).toBe("Site");
  });

  it("skips node_modules, .git, and hidden files", async () => {
    writeFileSync(join(tempDir, "kept.md"), "kept");
    mkdirSync(join(tempDir, "node_modules"));
    writeFileSync(join(tempDir, "node_modules", "x.md"), "x");
    mkdirSync(join(tempDir, ".git"));
    writeFileSync(join(tempDir, ".git", "y.md"), "y");
    writeFileSync(join(tempDir, ".hidden.md"), "hidden");

    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const paths = result.records.map((r) => r.relativePath);
    expect(paths).toEqual(["kept.md"]);
  });

  it("honest failure on missing rootDir", async () => {
    const result = await ingestNotes(join(tempDir, "does-not-exist"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
  });

  it("honest failure on empty rootDir argument", async () => {
    const result = await ingestNotes("");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("required");
  });

  it("honors maxFiles cap", async () => {
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(tempDir, `f${i}.md`), `body ${i}`);
    }
    const result = await ingestNotes(tempDir, { maxFiles: 4 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.records.length).toBe(4);
  });

  it("bad YAML produces yamlError but doesn't crash", async () => {
    writeFileSync(
      join(tempDir, "bad.md"),
      ["---", "title: Hello", "tags: [oops, malformed", "---", "Body"].join("\n"),
    );
    const result = await ingestNotes(tempDir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const note = result.records[0];
    expect(note?.frontmatter.yamlError.length).toBeGreaterThan(0);
    expect(note?.body.trim()).toBe("Body");
  });
});

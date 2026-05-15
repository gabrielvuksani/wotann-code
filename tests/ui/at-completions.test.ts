import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findAtToken, atMatches, applyAtCompletion } from "../../src/ui/at-completions.js";

describe("findAtToken", () => {
  it("finds @ at start of string", () => {
    const info = findAtToken("@file:src/foo", 13);
    expect(info?.start).toBe(0);
    expect(info?.token).toBe("@file:src/foo");
  });

  it("finds @ preceded by whitespace", () => {
    const info = findAtToken("hello @file:src/foo bar", 19);
    expect(info?.start).toBe(6);
    expect(info?.token).toBe("@file:src/foo");
  });

  it("returns null when @ is embedded mid-word (e.g. email)", () => {
    expect(findAtToken("foo@bar.com", 11)).toBeNull();
  });

  it("returns null when cursor is before any @", () => {
    expect(findAtToken("hello world", 5)).toBeNull();
  });

  it("returns null when whitespace appears between cursor and @", () => {
    expect(findAtToken("@foo bar", 8)).toBeNull();
  });

  it("token truncates at cursor when cursor is mid-token", () => {
    // value: "@file:src/foo" cursor at 9 (after "@file:src")
    const info = findAtToken("@file:src/foo", 9);
    expect(info?.token).toBe("@file:src");
  });

  it("token extends to value end when no trailing space", () => {
    const info = findAtToken("@bare", 5);
    expect(info?.token).toBe("@bare");
  });

  it("token stops at whitespace when text continues after token", () => {
    const info = findAtToken("@one two", 4);
    expect(info?.token).toBe("@one");
  });

  it("handles cursor at exact @ position", () => {
    const info = findAtToken("@", 1);
    expect(info?.token).toBe("@");
  });

  it("returns null for out-of-bounds cursor", () => {
    expect(findAtToken("abc", -1)).toBeNull();
    expect(findAtToken("abc", 99)).toBeNull();
  });
});

describe("atMatches — integration with getCompletions", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-at-"));
    mkdirSync(join(tmp, "src"), { recursive: true });
    writeFileSync(join(tmp, "src", "foo.ts"), "// foo");
    writeFileSync(join(tmp, "src", "bar.ts"), "// bar");
    writeFileSync(join(tmp, "README.md"), "# readme");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("returns empty array when no token", () => {
    expect(atMatches("hello world", 5, tmp)).toEqual([]);
  });

  it("returns type list for bare @", () => {
    const rows = atMatches("@", 1, tmp);
    expect(rows.length).toBeGreaterThan(0);
    // Each row's completion should start with @ and end with :
    for (const row of rows) {
      expect(row.completion).toMatch(/^@\w+:$/);
    }
  });

  it("returns file matches for @file:src", () => {
    const rows = atMatches("@file:src", 9, tmp);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.completion).toMatch(/^@file:/);
    }
  });

  it("label strips the @type: prefix", () => {
    const rows = atMatches("@file:", 6, tmp);
    if (rows.length > 0 && rows[0]) {
      expect(rows[0].label).not.toContain("@file:");
    }
  });

  it("empty result for nonexistent path", () => {
    const rows = atMatches("@file:nonexistent_dir_xyz", 25, tmp);
    expect(rows).toEqual([]);
  });
});

describe("applyAtCompletion", () => {
  it("replaces the token at its position", () => {
    const result = applyAtCompletion("hello @fi world", 9, "@file:src/foo.ts");
    expect(result.value).toBe("hello @file:src/foo.ts world");
    // Cursor lands right after the inserted completion + the trailing space.
    expect(result.cursor).toBe("hello @file:src/foo.ts ".length);
  });

  it("inserts at start when token is at start", () => {
    const result = applyAtCompletion("@", 1, "@file:foo");
    expect(result.value).toBe("@file:foo ");
  });

  it("falls back to inline insert when no active token", () => {
    const result = applyAtCompletion("hello world", 5, "@file:foo");
    expect(result.value).toBe("hello@file:foo world");
    expect(result.cursor).toBe("hello@file:foo".length);
  });

  it("trailing space added after completion", () => {
    const result = applyAtCompletion("@b", 2, "@file:bar.ts");
    expect(result.value.endsWith(" ")).toBe(true);
  });
});

import { describe, it, expect } from "vitest";
import {
  getCorpus,
  getEntryById,
  listByCategory,
  listByVendor,
  entryUrl,
  upstreamUrl,
  corpusSize,
} from "../../src/intelligence/prompt-corpus.js";

describe("prompt-corpus", () => {
  it("contains at least 28 entries", () => {
    expect(corpusSize()).toBeGreaterThanOrEqual(28);
    expect(getCorpus().length).toBe(corpusSize());
  });

  it("every entry has required fields", () => {
    for (const e of getCorpus()) {
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(e.tool).toBeTruthy();
      expect(e.vendor).toBeTruthy();
      expect(e.note.length).toBeGreaterThan(0);
      expect(e.path.length).toBeGreaterThan(0);
    }
  });

  it("ids are unique across the corpus", () => {
    const ids = getCorpus().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("getEntryById returns the matching entry", () => {
    const e = getEntryById("cursor");
    expect(e).toBeDefined();
    expect(e?.tool).toBe("Cursor");
  });

  it("getEntryById returns undefined for unknown id", () => {
    expect(getEntryById("not-a-real-id")).toBeUndefined();
  });

  it("listByCategory filters correctly", () => {
    const ide = listByCategory("ide-coding");
    expect(ide.length).toBeGreaterThan(0);
    expect(ide.every((e) => e.category === "ide-coding")).toBe(true);
  });

  it("listByVendor is case-insensitive", () => {
    const a = listByVendor("anthropic");
    const b = listByVendor("ANTHROPIC");
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);
  });

  it("entryUrl URL-encodes spaces in path segments", () => {
    const e = getEntryById("cursor");
    expect(e).toBeDefined();
    if (!e) return;
    const url = entryUrl(e);
    expect(url.startsWith("https://github.com/x1xhlol/")).toBe(true);
    expect(url).toContain("Cursor%20Prompts");
  });

  it("upstreamUrl returns the canonical repo URL", () => {
    expect(upstreamUrl()).toBe(
      "https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools",
    );
  });

  it("does not contain any actual prompt text content", () => {
    // Sanity check — we only ship pointers/metadata, never raw prompt
    // text. Each note should be short (≤140 chars) and not contain
    // long quoted blocks.
    for (const e of getCorpus()) {
      expect(e.note.length).toBeLessThanOrEqual(140);
      expect(e.note).not.toMatch(/```/);
    }
  });
});

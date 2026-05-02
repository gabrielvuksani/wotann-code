/**
 * Tests for data-loader registry + the 4 stdlib loaders.
 *
 * Coverage:
 *  1. registry resolves by extension and by explicit kind.
 *  2. registry returns honest error when no loader matches.
 *  3. markdownLoader reads a .md file and returns one doc.
 *  4. jsonLoader fans-out array roots into per-entry docs.
 *  5. jsonLoader returns parse error envelope on malformed JSON.
 *  6. csvLoader parses quoted fields and emits per-row docs.
 *  7. jsonlLoader emits per-line docs and reports parse errors with line number.
 *  8. defaultRegistry registers all four loaders.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { csvLoader } from "../../../src/intelligence/data-loaders/csv.js";
import { jsonLoader } from "../../../src/intelligence/data-loaders/json.js";
import { jsonlLoader } from "../../../src/intelligence/data-loaders/jsonl.js";
import { markdownLoader } from "../../../src/intelligence/data-loaders/markdown.js";
import {
  DataLoaderRegistry,
  defaultRegistry,
} from "../../../src/intelligence/data-loaders/registry.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-loaders-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("data-loaders/registry", () => {
  it("resolves by extension", async () => {
    const reg = new DataLoaderRegistry([markdownLoader, jsonLoader]);
    const path = join(tempDir, "x.md");
    writeFileSync(path, "# hi");
    const r = await reg.load(path);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs[0]?.text).toBe("# hi");
  });

  it("resolves by explicit kind", async () => {
    const reg = new DataLoaderRegistry([jsonLoader]);
    const r = await reg.load("buffer-id", { kind: "json", buffer: '{"a":1}' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs[0]?.text).toContain('"a"');
  });

  it("returns honest error when no loader matches", async () => {
    const reg = new DataLoaderRegistry([markdownLoader]);
    const r = await reg.load("/tmp/x.unknown");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("no DataLoader");
  });

  it("defaultRegistry pre-registers all four loaders", async () => {
    const reg = await defaultRegistry();
    expect(reg.has("markdown")).toBe(true);
    expect(reg.has("json")).toBe(true);
    expect(reg.has("csv")).toBe(true);
    expect(reg.has("jsonl")).toBe(true);
    expect(reg.list().length).toBe(4);
  });
});

describe("data-loaders/markdown", () => {
  it("reads a .md file into one doc", async () => {
    const path = join(tempDir, "n.md");
    writeFileSync(path, "# Title\nbody");
    const r = await markdownLoader.load(path);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(1);
    expect(r.docs[0]?.text).toContain("Title");
  });

  it("surfaces read errors", async () => {
    const r = await markdownLoader.load("/nope/this/does/not/exist.md");
    expect(r.ok).toBe(false);
  });
});

describe("data-loaders/json", () => {
  it("fans-out an array root into per-entry docs", async () => {
    const r = await jsonLoader.load("buf", { buffer: JSON.stringify([{ a: 1 }, { a: 2 }]) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(2);
    expect(r.docs[0]?.id).toContain("#0");
  });

  it("returns one doc for an object root", async () => {
    const r = await jsonLoader.load("buf", { buffer: '{"a":1}' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(1);
  });

  it("returns parse error envelope on malformed JSON", async () => {
    const r = await jsonLoader.load("buf", { buffer: "{not json" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("JSON parse error");
  });
});

describe("data-loaders/csv", () => {
  it("parses headers and per-row docs", async () => {
    const r = await csvLoader.load("buf.csv", {
      buffer: "a,b\n1,2\n3,4",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(2);
    expect(r.docs[0]?.text).toContain("a: 1");
    expect(r.docs[1]?.text).toContain("b: 4");
  });

  it("handles quoted fields and embedded commas", async () => {
    const r = await csvLoader.load("buf.csv", {
      buffer: 'name,note\n"Smith, John","says ""hi"""',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(1);
    expect(r.docs[0]?.text).toContain("Smith, John");
    expect(r.docs[0]?.text).toContain('says "hi"');
  });

  it("returns error when no header row", async () => {
    const r = await csvLoader.load("buf.csv", { buffer: "" });
    expect(r.ok).toBe(false);
  });
});

describe("data-loaders/jsonl", () => {
  it("emits per-line docs with line numbers", async () => {
    const r = await jsonlLoader.load("buf.jsonl", {
      buffer: '{"a":1}\n{"a":2}\n',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(2);
    expect(r.docs[1]?.meta?.["lineNumber"]).toBe(2);
  });

  it("reports parse error with the offending line number", async () => {
    const r = await jsonlLoader.load("buf.jsonl", {
      buffer: '{"a":1}\nnot json\n{"a":3}',
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("line 2");
  });

  it("skips blank lines", async () => {
    const r = await jsonlLoader.load("buf.jsonl", {
      buffer: '{"a":1}\n\n\n{"a":2}\n',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.docs.length).toBe(2);
  });
});

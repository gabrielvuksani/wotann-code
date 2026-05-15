/**
 * Tests for mineru — layout-aware PDF extractor adapter.
 *
 * Coverage (≥8 cases, no real MinerU install required):
 *  1. detectMineru returns missing-tooling cleanly when env is empty
 *     AND `magic-pdf` is not on PATH (via injected whichImpl stub).
 *  2. detectMineru picks up MINERU_URL when set (server mode).
 *  3. detectMineru prefers MINERU_URL over CLI when both are present.
 *  4. extractWithMineru returns missing-tooling envelope when nothing
 *     is available.
 *  5. extractWithMineru rejects empty pdfPath / outputDir with typed
 *     error (not a missing-tooling envelope — those are guard errors).
 *  6. CLI mode: spawn stubbed via injected execFile factory; verifies
 *     argv passed correctly and result is normalized from the
 *     content_list.json stub.
 *  7. CLI mode: clean exit but no markdown produced → typed error.
 *  8. CLI mode: empty content_list.json → 0 tables/formulas, ok:true.
 *  9. Server mode: stubbed fetch returns mock JSON, adapter normalizes
 *     it into records with table/formula counts.
 * 10. Server mode error: 500 surface as typed error.
 * 11. createMineruExtractor returns a MultimodalExtractor that matches
 *     .pdf, runs end-to-end, and conforms to the multimodal-extract
 *     record contract.
 * 12. createMineruExtractor surfaces missing-tooling via the
 *     MultimodalResult hint channel.
 */

import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMineruExtractor,
  detectMineru,
  extractWithMineru,
  type ExecFileImpl,
  type FetchImpl,
  type MineruDeps,
  type WhichImpl,
} from "../../../src/intelligence/extractors/mineru.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-mineru-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const stubWhichMissing: WhichImpl = async () => null;
const stubWhichFound = (path: string): WhichImpl => async () => path;

describe("detectMineru", () => {
  it("returns missing-tooling cleanly when env is empty and magic-pdf absent", async () => {
    const result = await detectMineru({}, { which: stubWhichMissing });
    expect(result.available).toBe(false);
    expect(result.mode).toBe(null);
    expect(result.reason).toBeDefined();
    expect(result.reason).toContain("MinerU not detected");
  });

  it("picks up MINERU_URL when set (server mode)", async () => {
    const result = await detectMineru(
      { MINERU_URL: "http://mineru.local:8080" },
      { which: stubWhichMissing },
    );
    expect(result.available).toBe(true);
    expect(result.mode).toBe("server");
    expect(result.serverUrl).toBe("http://mineru.local:8080");
  });

  it("prefers MINERU_URL over CLI when both are present", async () => {
    const result = await detectMineru(
      { MINERU_URL: "http://srv:1" },
      { which: stubWhichFound("/usr/local/bin/magic-pdf") },
    );
    expect(result.mode).toBe("server");
    // bin path should NOT be populated when server wins
    expect(result.binPath).toBeUndefined();
  });

  it("falls back to CLI when only magic-pdf is on PATH", async () => {
    const result = await detectMineru(
      {},
      { which: stubWhichFound("/opt/homebrew/bin/magic-pdf") },
    );
    expect(result.mode).toBe("cli");
    expect(result.binPath).toBe("/opt/homebrew/bin/magic-pdf");
    expect(result.available).toBe(true);
  });
});

describe("extractWithMineru — guard errors", () => {
  it("rejects empty pdfPath with typed error (not missing-tooling)", async () => {
    const result = await extractWithMineru(
      { pdfPath: "", outputDir: tempDir },
      {},
      { which: stubWhichMissing },
    );
    expect(result.ok).toBe(false);
    expect(result.kind).toBeUndefined();
    expect(result.error).toContain("pdfPath is required");
  });

  it("rejects empty outputDir with typed error", async () => {
    const result = await extractWithMineru(
      { pdfPath: "/x.pdf", outputDir: "" },
      {},
      { which: stubWhichMissing },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("outputDir is required");
  });

  it("returns missing-tooling envelope when adapter not available", async () => {
    const result = await extractWithMineru(
      { pdfPath: "/x.pdf", outputDir: tempDir },
      {}, // empty env
      { which: stubWhichMissing },
    );
    expect(result.ok).toBe(false);
    expect(result.kind).toBe("missing-tooling");
    expect(result.error).toContain("MinerU not detected");
  });
});

describe("extractWithMineru — CLI mode", () => {
  function setupCliOutput(
    base: string,
    blocks: unknown[],
    markdown: string,
  ): { pdfPath: string } {
    const pdfPath = join(tempDir, `${base}.pdf`);
    writeFileSync(pdfPath, "%PDF-1.7\nstub\n");
    const outDir = join(tempDir, base, "auto");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${base}.md`), markdown);
    writeFileSync(
      join(outDir, `${base}_content_list.json`),
      JSON.stringify(blocks),
    );
    return { pdfPath };
  }

  it("spawns magic-pdf with the right argv and normalizes content_list", async () => {
    const { pdfPath } = setupCliOutput(
      "sample",
      [
        { type: "text", text: "Hello world", page_idx: 0 },
        { type: "table", table_body: "| a | b |\n|---|---|\n| 1 | 2 |", page_idx: 1 },
        { type: "equation", text: "E = mc^2", page_idx: 1 },
        { type: "image", img_path: "images/1.png", page_idx: 2 },
        { type: "junk-unknown", text: "ignored" }, // filtered
      ],
      "# Sample\n\nHello world",
    );

    const captured: { file?: string; args?: readonly string[] } = {};
    const execStub: ExecFileImpl = async (file, args) => {
      captured.file = file;
      captured.args = args;
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const deps: MineruDeps = {
      which: stubWhichFound("/fake/magic-pdf"),
      execFile: execStub,
    };
    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      {},
      deps,
    );

    expect(captured.file).toBe("/fake/magic-pdf");
    expect(captured.args).toEqual(["-p", pdfPath, "-o", tempDir, "-m", "auto"]);

    expect(result.ok).toBe(true);
    expect(result.markdown).toContain("Hello world");
    expect(result.tables).toBe(1);
    expect(result.formulas).toBe(1);
    expect(result.pages).toBe(3); // max page_idx 2 → 3 pages
    expect(result.records?.length).toBe(4); // text, table, formula, image
    expect(result.jsonPath).toContain("_content_list.json");

    // Record shape matches multimodal-extract contract
    const tableRec = result.records?.find((r) => r.type === "table");
    expect(tableRec?.sourcePath).toBe(pdfPath);
    expect(tableRec?.page).toBe(2); // 1-indexed
    expect(typeof tableRec?.content).toBe("string");
  });

  it("clean CLI exit but no markdown produced → typed error", async () => {
    const pdfPath = join(tempDir, "ghost.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");
    // intentionally do NOT create output dir/files

    const execStub: ExecFileImpl = async () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      {},
      { which: stubWhichFound("/fake/magic-pdf"), execFile: execStub },
    );
    expect(result.ok).toBe(false);
    expect(result.kind).toBeUndefined();
    expect(result.error).toContain("no markdown");
  });

  it("non-zero CLI exit surfaces stderr", async () => {
    const pdfPath = join(tempDir, "broken.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");
    const execStub: ExecFileImpl = async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "torch.cuda: out of memory",
    });
    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      {},
      { which: stubWhichFound("/fake/magic-pdf"), execFile: execStub },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("magic-pdf exit 1");
    expect(result.error).toContain("out of memory");
  });

  it("empty content_list.json → 0 tables/formulas, ok:true", async () => {
    const { pdfPath } = setupCliOutput("empty", [], "# Empty doc");
    const execStub: ExecFileImpl = async () => ({ exitCode: 0, stdout: "", stderr: "" });

    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      {},
      { which: stubWhichFound("/fake/magic-pdf"), execFile: execStub },
    );
    expect(result.ok).toBe(true);
    expect(result.tables).toBe(0);
    expect(result.formulas).toBe(0);
    expect(result.pages).toBe(0);
    expect(result.records?.length).toBe(0);
    expect(result.markdown).toBe("# Empty doc");
  });

  it("supports older MinerU layout without auto/ segment", async () => {
    const base = "legacy";
    const pdfPath = join(tempDir, `${base}.pdf`);
    writeFileSync(pdfPath, "%PDF-1.7\n");
    const outDir = join(tempDir, base);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${base}.md`), "legacy");
    writeFileSync(join(outDir, `${base}_content_list.json`), "[]");

    const execStub: ExecFileImpl = async () => ({ exitCode: 0, stdout: "", stderr: "" });
    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      {},
      { which: stubWhichFound("/fake/magic-pdf"), execFile: execStub },
    );
    expect(result.ok).toBe(true);
    expect(result.markdown).toBe("legacy");
  });
});

describe("extractWithMineru — server mode", () => {
  it("stubbed fetch returns mock JSON, adapter normalises it", async () => {
    const pdfPath = join(tempDir, "remote.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");

    const captured: { url?: string; method?: string } = {};
    const fetchStub: FetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.url = String(input);
      captured.method = init?.method;
      return new Response(
        JSON.stringify({
          markdown: "# Remote\n",
          pages: 4,
          content_list: [
            { type: "text", text: "Body", page_idx: 0 },
            { type: "table", table_body: "tbl", page_idx: 1 },
            { type: "formula", text: "x = 1", page_idx: 2 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as FetchImpl;

    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      { MINERU_URL: "http://mineru.local:8080/" },
      { fetch: fetchStub },
    );

    expect(captured.url).toBe("http://mineru.local:8080/extract");
    expect(captured.method).toBe("POST");

    expect(result.ok).toBe(true);
    expect(result.markdown).toBe("# Remote\n");
    expect(result.pages).toBe(4);
    expect(result.tables).toBe(1);
    expect(result.formulas).toBe(1);
    expect(result.records?.length).toBe(3);
    expect(result.records?.[0]?.sourcePath).toBe(pdfPath);
  });

  it("server 500 surfaces as typed error", async () => {
    const pdfPath = join(tempDir, "err.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");
    const fetchStub: FetchImpl = (async () =>
      new Response("boom", { status: 500, statusText: "Internal Server Error" })) as unknown as FetchImpl;

    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      { MINERU_URL: "http://mineru.local:8080" },
      { fetch: fetchStub },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("500");
    expect(result.error).toContain("Internal Server Error");
  });

  it("server returns invalid JSON → typed error", async () => {
    const pdfPath = join(tempDir, "badjson.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");
    const fetchStub: FetchImpl = (async () =>
      new Response("not json", { status: 200 })) as unknown as FetchImpl;

    const result = await extractWithMineru(
      { pdfPath, outputDir: tempDir },
      { MINERU_URL: "http://mineru.local:8080" },
      { fetch: fetchStub },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("invalid JSON");
  });
});

describe("createMineruExtractor — MultimodalRegistry adapter", () => {
  it("matches .pdf only and end-to-end normalizes to MultimodalResult", async () => {
    const pdfPath = join(tempDir, "wired.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");
    const base = "wired";
    const outDir = join(tempDir, "out", base, "auto");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${base}.md`), "# Wired");
    writeFileSync(
      join(outDir, `${base}_content_list.json`),
      JSON.stringify([{ type: "text", text: "x", page_idx: 0 }]),
    );

    const execStub: ExecFileImpl = async () => ({ exitCode: 0, stdout: "", stderr: "" });
    const adapter = createMineruExtractor({
      outputDir: join(tempDir, "out"),
      env: {},
      deps: { which: stubWhichFound("/fake/magic-pdf"), execFile: execStub },
    });

    expect(adapter.name).toBe("mineru");
    expect(adapter.match(pdfPath)).toBe(true);
    expect(adapter.match("/x.docx")).toBe(false);
    expect(adapter.match("/X.PDF")).toBe(true); // case-insensitive

    const result = await adapter.run(pdfPath);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extractor).toBe("mineru");
    expect(result.records.length).toBeGreaterThan(0);
    // Shape conforms to MultimodalRecord
    const rec = result.records[0];
    expect(rec?.type).toBeDefined();
    expect(rec?.content).toBeDefined();
    expect(rec?.sourcePath).toBe(pdfPath);
  });

  it("surfaces missing-tooling via the MultimodalResult hint channel", async () => {
    const pdfPath = join(tempDir, "absent.pdf");
    writeFileSync(pdfPath, "%PDF-1.7\n");

    const adapter = createMineruExtractor({
      outputDir: tempDir,
      env: {},
      deps: { which: stubWhichMissing },
    });
    const result = await adapter.run(pdfPath);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("MinerU not detected");
    expect(result.hint).toContain("MinerU not installed");
  });
});

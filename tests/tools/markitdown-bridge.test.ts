/**
 * Tests for src/tools/markitdown-bridge.ts (Port D).
 *
 * Verifies the routing layer:
 *   - classifyForTest correctly maps every supported extension
 *   - convertToMarkdown returns honest errors for missing files,
 *     unsupported extensions, and missing-tooling paths
 *   - text/.md/.html files round-trip via the read-and-return path
 *
 * Heavy real-format tests (PDF/DOCX/XLSX) live in their respective
 * processor test suites; here we focus on the dispatcher correctness
 * + honest-error behavior.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  convertToMarkdown,
  classifyForTest,
  getMarkitdownCapabilities,
  type MarkitdownKind,
} from "../../src/tools/markitdown-bridge.js";

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "wotann-markitdown-test-"));
});

afterEach(() => {
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

describe("classifyForTest (extension routing)", () => {
  const cases: Array<readonly [string, MarkitdownKind]> = [
    ["doc.pdf", "pdf"],
    ["DOC.PDF", "pdf"],
    ["report.docx", "docx"],
    ["data.xlsx", "xlsx"],
    ["deck.pptx", "pptx"],
    ["book.epub", "epub"],
    ["BOOK.EPUB", "epub"],
    ["archive.zip", "zip"],
    ["photo.png", "image"],
    ["scan.jpg", "image"],
    ["scan.JPEG", "image"],
    ["voice.mp3", "audio"],
    ["voice.wav", "audio"],
    ["voice.m4a", "audio"],
    ["notes.txt", "text"],
    ["readme.md", "text"],
    ["page.html", "text"],
    ["data.csv", "text"],
    ["binary.exe", "unsupported"],
    ["unknown", "unsupported"],
  ];

  for (const [filename, kind] of cases) {
    it(`classifies ${filename} as ${kind}`, () => {
      expect(classifyForTest(filename)).toBe(kind);
    });
  }
});

describe("convertToMarkdown — error paths", () => {
  it("returns ok:false when the file does not exist", async () => {
    const result = await convertToMarkdown("/nonexistent/path.pdf");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/file not found/);
    }
  });

  it("returns ok:false for unsupported extensions", async () => {
    const file = join(workDir, "weird.xyz");
    writeFileSync(file, "irrelevant", "utf-8");
    const result = await convertToMarkdown(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("unsupported");
      expect(result.error).toMatch(/unsupported file type/);
    }
  });

  it("returns honest 'missing-tooling' or 'audio' error when no audio API key is set", async () => {
    const file = join(workDir, "voice.mp3");
    writeFileSync(file, "fake mp3 bytes", "utf-8");
    const env = { ...process.env };
    delete process.env["OPENAI_API_KEY"];
    delete process.env["DEEPGRAM_API_KEY"];
    try {
      const result = await convertToMarkdown(file);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(["audio", "missing-tooling"]).toContain(result.kind);
        expect(result.hint).toBeDefined();
      }
    } finally {
      process.env = env;
    }
  });

  it("returns ok:false when audio explicit provider has no key set", async () => {
    const file = join(workDir, "voice.wav");
    writeFileSync(file, "fake wav bytes", "utf-8");
    const env = { ...process.env };
    delete process.env["OPENAI_API_KEY"];
    delete process.env["DEEPGRAM_API_KEY"];
    try {
      const result = await convertToMarkdown(file, { audioProvider: "openai" });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/OPENAI_API_KEY/);
      }
    } finally {
      process.env = env;
    }
  });
});

describe("getMarkitdownCapabilities", () => {
  it("reports runtime-probed status for every advertised ingestion kind", async () => {
    const env = { ...process.env };
    delete process.env["OPENAI_API_KEY"];
    delete process.env["DEEPGRAM_API_KEY"];
    try {
      const report = await getMarkitdownCapabilities();
      const byKind = new Map(report.capabilities.map((capability) => [capability.kind, capability]));

      expect(report.supportedExtensions).toContain(".pdf");
      expect(report.supportedExtensions).toContain(".pptx");
      expect(report.supportedExtensions).toContain(".epub");
      expect(report.supportedExtensions).toContain(".zip");
      expect(byKind.get("pdf")?.status).toBe("available");
      expect(byKind.get("docx")?.status).toBe("available");
      expect(byKind.get("xlsx")?.status).toBe("available");
      expect(byKind.get("epub")?.status).toBe("available");
      expect(byKind.get("zip")?.status).toBe("available");
      expect(byKind.get("text")?.status).toBe("available");
      expect(byKind.get("audio")?.status).toBe("requires_key");
      expect(byKind.get("audio")?.missing).toContain("DEEPGRAM_API_KEY");
      expect(JSON.stringify(report)).not.toContain("sk-");
    } finally {
      process.env = env;
    }
  });
});

describe("convertToMarkdown — text round-trip", () => {
  it("reads .md files verbatim", async () => {
    const file = join(workDir, "note.md");
    const content = "# hello\n\nworld";
    writeFileSync(file, content, "utf-8");
    const result = await convertToMarkdown(file);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.kind).toBe("text");
      expect(result.markdown).toBe(content);
      expect(result.metadata?.["truncated"]).toBe(false);
    }
  });

  it("truncates text files at maxChars", async () => {
    const file = join(workDir, "big.txt");
    writeFileSync(file, "x".repeat(1000), "utf-8");
    const result = await convertToMarkdown(file, { maxChars: 100 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.markdown).toHaveLength(100);
      expect(result.metadata?.["truncated"]).toBe(true);
    }
  });

  it("reads .html files as text (no parsing)", async () => {
    const file = join(workDir, "page.html");
    const html = "<html><body>raw</body></html>";
    writeFileSync(file, html, "utf-8");
    const result = await convertToMarkdown(file);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.markdown).toContain("raw");
    }
  });
});

describe("convertToMarkdown — epub honest error path", () => {
  it("returns ok:false with explicit error when .epub is not a valid zip", async () => {
    const file = join(workDir, "broken.epub");
    writeFileSync(file, "not a real epub buffer", "utf-8");
    const result = await convertToMarkdown(file);
    // Either the zip central-dir read fails, or the container.xml is
    // missing — both yield ok:false with kind:"epub".
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("epub");
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe("convertToMarkdown — zip honest error path", () => {
  it("returns ok:false with explicit error when .zip is not a valid archive", async () => {
    const file = join(workDir, "broken.zip");
    writeFileSync(file, "definitely not a zip", "utf-8");
    const result = await convertToMarkdown(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("zip");
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe("convertToMarkdown — pptx honest error path", () => {
  it("surfaces 'missing-tooling' kind when python markitdown is unavailable", async () => {
    const file = join(workDir, "deck.pptx");
    // Empty pptx — we don't care about the content because the probe
    // for `python3 -c 'import markitdown'` runs first. If markitdown
    // happens to be installed in the test env, we get a different
    // failure path; either way the result is `ok: false` because the
    // fake pptx isn't a real zip archive.
    writeFileSync(file, "fake pptx bytes", "utf-8");
    const result = await convertToMarkdown(file);
    // We accept either of the two honest failure modes:
    //   - kind === "missing-tooling" when python+markitdown not installed
    //   - kind === "pptx" with an error when python+markitdown ARE
    //     installed but cannot parse the fake bytes
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(["missing-tooling", "pptx"]).toContain(result.kind);
    }
  });
});

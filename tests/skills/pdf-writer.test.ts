import { describe, it, expect } from "vitest";
import {
  createPdfBuffer,
  smokePdfDocument,
  type PdfDocument,
} from "../../src/skills/anthropic-imports/pdf-writer.js";

describe("pdf-writer", () => {
  it("emits a buffer that begins with the PDF magic header", () => {
    const buf = createPdfBuffer(smokePdfDocument());
    const head = buf.subarray(0, 5).toString("binary");
    expect(head).toBe("%PDF-");
  });

  it("ends with the EOF trailer marker", () => {
    const buf = createPdfBuffer(smokePdfDocument());
    const tail = buf.subarray(buf.length - 6).toString("binary");
    expect(tail).toContain("%%EOF");
  });

  it("contains required PDF object markers", () => {
    const buf = createPdfBuffer(smokePdfDocument());
    const ascii = buf.toString("binary");
    expect(ascii).toContain("/Type /Catalog");
    expect(ascii).toContain("/Type /Pages");
    expect(ascii).toContain("/Type /Page ");
    expect(ascii).toContain("/Type /Font");
    expect(ascii).toContain("xref");
    expect(ascii).toContain("trailer");
    expect(ascii).toContain("startxref");
  });

  it("escapes literal-string special chars (paren and backslash)", () => {
    const doc: PdfDocument = {
      metadata: { title: "T (paren) \\back" },
      body: [{ kind: "paragraph", text: "x (y) \\z" }],
    };
    const buf = createPdfBuffer(doc);
    const ascii = buf.toString("binary");
    expect(ascii).toContain("(T \\(paren\\) \\\\back)");
  });

  it("rejects an unknown block kind", () => {
    const bad = {
      metadata: {},
      body: [{ kind: "image" as const, text: "" }],
    } as unknown as PdfDocument;
    expect(() => createPdfBuffer(bad)).toThrow(/unknown block kind/);
  });

  it("rejects a non-string block text", () => {
    const bad = {
      metadata: {},
      body: [{ kind: "paragraph", text: 42 as unknown as string }],
    } as PdfDocument;
    expect(() => createPdfBuffer(bad)).toThrow(/text must be a string/);
  });

  it("paginates when content overflows a single page", () => {
    const lots = Array.from({ length: 80 }, (_, i) => `line ${i}`);
    const doc: PdfDocument = {
      metadata: { title: "long" },
      body: lots.map((t) => ({ kind: "paragraph" as const, text: t })),
    };
    const buf = createPdfBuffer(doc);
    const ascii = buf.toString("binary");
    // Each Page object is wrapped with `obj\n<< /Type /Page` — count pages.
    const pageMatches = ascii.match(/\/Type \/Page \//g) ?? [];
    expect(pageMatches.length).toBeGreaterThan(1);
  });

  it("includes Helvetica + Helvetica-Bold font declarations", () => {
    const buf = createPdfBuffer(smokePdfDocument());
    const ascii = buf.toString("binary");
    expect(ascii).toContain("/BaseFont /Helvetica");
    expect(ascii).toContain("/BaseFont /Helvetica-Bold");
  });

  it("smoke document produces non-trivial output", () => {
    const buf = createPdfBuffer(smokePdfDocument());
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.length).toBeLessThan(20_000);
  });

  it("includes document Info dictionary fields", () => {
    const buf = createPdfBuffer({
      metadata: {
        title: "TitleX",
        author: "AuthorY",
        subject: "SubjectZ",
        creator: "wotann",
      },
      body: [{ kind: "paragraph", text: "hi" }],
    });
    const ascii = buf.toString("binary");
    expect(ascii).toContain("/Title (TitleX)");
    expect(ascii).toContain("/Author (AuthorY)");
    expect(ascii).toContain("/Subject (SubjectZ)");
    expect(ascii).toContain("/Producer (WOTANN-pdf-writer)");
  });
});

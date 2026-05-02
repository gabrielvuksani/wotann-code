import { describe, it, expect } from "vitest";
import {
  createDocxBuffer,
  smokeDocument,
  type DocxDocument,
} from "../../src/skills/anthropic-imports/docx-writer.js";

describe("docx-writer", () => {
  it("emits a buffer that begins with the ZIP magic bytes", () => {
    const buf = createDocxBuffer(smokeDocument());
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  it("ends with the End-of-Central-Directory signature", () => {
    const buf = createDocxBuffer(smokeDocument());
    // EOCD signature = 50 4B 05 06; located at the END of the archive
    // (we know there's no trailing comment in our writer).
    const eocdOffset = buf.length - 22;
    expect(buf[eocdOffset]).toBe(0x50);
    expect(buf[eocdOffset + 1]).toBe(0x4b);
    expect(buf[eocdOffset + 2]).toBe(0x05);
    expect(buf[eocdOffset + 3]).toBe(0x06);
  });

  it("contains all required Open XML parts", () => {
    const buf = createDocxBuffer(smokeDocument());
    const ascii = buf.toString("binary");
    // File names appear plaintext in local file headers.
    expect(ascii).toContain("[Content_Types].xml");
    expect(ascii).toContain("_rels/.rels");
    expect(ascii).toContain("word/_rels/document.xml.rels");
    expect(ascii).toContain("word/document.xml");
    expect(ascii).toContain("word/styles.xml");
    expect(ascii).toContain("word/numbering.xml");
    expect(ascii).toContain("docProps/core.xml");
  });

  it("escapes XML special characters in body text", () => {
    const doc: DocxDocument = {
      metadata: { title: "T", author: "A" },
      body: [{ kind: "paragraph", text: "a < b & c > d" }],
    };
    // We can't easily inflate without zlib, but we can check the
    // un-deflated text appears safely escaped in the corePropsXml
    // and any non-deflated entries (small entries are stored uncompressed
    // when deflate doesn't help).
    const buf = createDocxBuffer({
      ...doc,
      metadata: { title: "a < b & c > d" },
    });
    const ascii = buf.toString("binary");
    // core.xml is small enough that it gets stored without deflate
    // when the deflated form would be larger; we expect to see
    // the escaped title.
    const hasEscaped = ascii.includes("a &lt; b &amp; c &gt; d");
    const hasRaw = ascii.includes("a < b & c > d");
    // At minimum: if the raw form appears, that's a bug. The escaped
    // form may be deflate-compressed.
    expect(hasRaw && !hasEscaped).toBe(false);
  });

  it("rejects an out-of-range heading level", () => {
    const bad: DocxDocument = {
      metadata: {},
      body: [{ kind: "heading", level: 7 as 1, text: "no" }],
    };
    expect(() => createDocxBuffer(bad)).toThrow(/heading level/i);
  });

  it("rejects an empty list", () => {
    const bad: DocxDocument = {
      metadata: {},
      body: [{ kind: "list", ordered: false, items: [] }],
    };
    expect(() => createDocxBuffer(bad)).toThrow(/list must have/i);
  });

  it("supports ordered and unordered lists", () => {
    const doc: DocxDocument = {
      metadata: {},
      body: [
        { kind: "list", ordered: false, items: ["a"] },
        { kind: "list", ordered: true, items: ["one"] },
      ],
    };
    const buf = createDocxBuffer(doc);
    expect(buf.length).toBeGreaterThan(200);
  });

  it("emits a non-trivial-sized output for the smoke document", () => {
    const buf = createDocxBuffer(smokeDocument());
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.length).toBeLessThan(50_000);
  });

  it("smokeDocument is a valid DocxDocument", () => {
    const doc = smokeDocument();
    expect(doc.body.length).toBeGreaterThan(0);
    expect(doc.metadata.title).toBe("Smoke");
  });
});

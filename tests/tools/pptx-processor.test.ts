/**
 * pptx-processor tests
 *
 * Strategy: rather than commit a real PPTX binary into the repo, we
 * write a tiny pure-Node ZIP builder in this test file. PPTX is just
 * "zip of XML", so we can construct a valid minimal PPTX from inline
 * XML strings and exercise the full parser path against it.
 *
 * The builder writes:
 *   - one Local File Header + payload per entry
 *   - one Central Directory record per entry
 *   - one End of Central Directory Record at the tail
 *
 * Compression is intentionally a mix of stored (method=0) and deflate
 * (method=8) so we cover both branches of `readEntryBytes`.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { deflateRawSync } from "node:zlib";

import { extractPptxToMarkdown } from "../../src/tools/pptx-processor.js";

// ── Test fixture: minimal PPTX (ZIP) builder ───────────────────────────

interface FixtureEntry {
  readonly name: string;
  readonly content: string;
  readonly deflate?: boolean; // true = method 8, false/undefined = method 0
}

/**
 * CRC-32 (PKZIP polynomial). Required field in the local + central
 * headers; using 0 works for many readers but our own parser does
 * NOT verify the CRC so even 0 would be tolerated — still, we compute
 * it correctly so the fixture would round-trip through `unzip` too.
 */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildPptx(entries: readonly FixtureEntry[]): Buffer {
  const parts: Buffer[] = [];
  const cdRecords: Buffer[] = [];
  let offset = 0;

  for (const ent of entries) {
    const raw = Buffer.from(ent.content, "utf-8");
    const useDeflate = ent.deflate === true;
    const payload = useDeflate ? deflateRawSync(raw) : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(ent.name, "utf-8");

    // Local File Header (30 bytes + name + payload)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0, 6); // flags
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0, 12); // mod date
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18); // compressed size
    lfh.writeUInt32LE(raw.length, 22); // uncompressed size
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra length
    parts.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0, 8); // flags
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12); // mod time
    cdh.writeUInt16LE(0, 14); // mod date
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra length
    cdh.writeUInt16LE(0, 32); // comment length
    cdh.writeUInt16LE(0, 34); // disk number
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42); // local header offset
    cdRecords.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + payload.length;
  }

  const cdStart = offset;
  for (const r of cdRecords) parts.push(r);
  let cdSize = 0;
  for (const r of cdRecords) cdSize += r.length;

  // EOCD
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8); // entries on disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20); // comment length
  parts.push(eocd);

  return Buffer.concat(parts);
}

/** Minimal content-types stub — not parsed by our processor but a real PPTX has one. */
const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`;

/** Build a slide XML body with the given text runs and optional pictures. */
function slideXml(runs: readonly string[], picCount = 0): string {
  const picBlock = (i: number) =>
    `<p:pic><p:nvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId${i + 1}"/></p:blipFill></p:pic>`;
  const runBlock = (t: string) => `<a:r><a:rPr/><a:t>${t}</a:t></a:r>`;
  const paragraphs = runs.map((r) => `<a:p><a:pPr/>${runBlock(r)}</a:p>`).join("");
  const pics = Array.from({ length: picCount }, (_, i) => picBlock(i)).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp><p:txBody>${paragraphs}</p:txBody></p:sp>
      ${pics}
    </p:spTree>
  </p:cSld>
</p:sld>`;
}

function notesXml(runs: readonly string[]): string {
  const runBlock = (t: string) => `<a:r><a:rPr/><a:t>${t}</a:t></a:r>`;
  const paragraphs = runs.map((r) => `<a:p><a:pPr/>${runBlock(r)}</a:p>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
         xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`;
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("extractPptxToMarkdown", () => {
  it("returns ok:true with slideCount=0 for an empty pptx (no slide xml entries)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "empty.pptx");
      const buf = buildPptx([{ name: "[Content_Types].xml", content: CONTENT_TYPES_XML }]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(0);
      expect(r.notesCount).toBe(0);
      expect(r.mediaCount).toBe(0);
      expect(r.markdown).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts text from a single-slide pptx with `## Slide 1` heading", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "single.pptx");
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        {
          name: "ppt/slides/slide1.xml",
          content: slideXml(["Hello WOTANN", "Subtitle line"]),
          deflate: true,
        },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(1);
      expect(r.markdown).toContain("## Slide 1");
      expect(r.markdown).toContain("Hello WOTANN");
      expect(r.markdown).toContain("Subtitle line");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves slide order for multi-slide pptx (slide 1 before slide 2 before slide 10)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "multi.pptx");
      // Intentionally write entries out of order (slide10 before slide2)
      // to verify the processor sorts numerically, not lexicographically.
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        { name: "ppt/slides/slide10.xml", content: slideXml(["TENTH"]), deflate: true },
        { name: "ppt/slides/slide1.xml", content: slideXml(["FIRST"]) },
        { name: "ppt/slides/slide2.xml", content: slideXml(["SECOND"]), deflate: true },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(3);
      const md = r.markdown ?? "";
      const idx1 = md.indexOf("FIRST");
      const idx2 = md.indexOf("SECOND");
      const idx10 = md.indexOf("TENTH");
      expect(idx1).toBeGreaterThanOrEqual(0);
      expect(idx2).toBeGreaterThan(idx1);
      expect(idx10).toBeGreaterThan(idx2);
      // Headings should reflect the actual slide numbers.
      expect(md).toContain("## Slide 1");
      expect(md).toContain("## Slide 2");
      expect(md).toContain("## Slide 10");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("includes speaker notes under a `### Notes` section when notesSlideN.xml exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "notes.pptx");
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        {
          name: "ppt/slides/slide1.xml",
          content: slideXml(["Title with notes"]),
          deflate: true,
        },
        {
          name: "ppt/notesSlides/notesSlide1.xml",
          content: notesXml(["This is a speaker note.", "Second line of notes."]),
          deflate: true,
        },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(1);
      expect(r.notesCount).toBe(1);
      expect(r.markdown).toContain("### Notes");
      expect(r.markdown).toContain("This is a speaker note.");
      expect(r.markdown).toContain("Second line of notes.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits ![image] markers for each <p:pic> element in slide reading order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "images.pptx");
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        {
          name: "ppt/slides/slide1.xml",
          content: slideXml(["Heading"], 2),
          deflate: true,
        },
        // Media files should also be counted.
        { name: "ppt/media/image1.png", content: "FAKE-PNG-BYTES" },
        { name: "ppt/media/image2.jpg", content: "FAKE-JPG-BYTES" },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(1);
      expect(r.mediaCount).toBe(2);
      expect(r.markdown).toContain("![image](slide_1_image_1)");
      expect(r.markdown).toContain("![image](slide_1_image_2)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns ok:false with a clear error for a malformed (non-zip) file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "bad.pptx");
      writeFileSync(path, "This is just plain text — definitely not a PPTX.");
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(false);
      expect(typeof r.error).toBe("string");
      expect((r.error ?? "").toLowerCase()).toContain("invalid pptx");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns ok:false with a clear error for a missing file", async () => {
    const r = await extractPptxToMarkdown({
      pptxPath: "/nonexistent/path/does/not/exist.pptx",
    });
    expect(r.ok).toBe(false);
    expect(typeof r.error).toBe("string");
    expect((r.error ?? "").toLowerCase()).toContain("cannot read pptx");
  });

  it("decodes XML entities in slide text (amp, lt, quot, numeric refs)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "entities.pptx");
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        {
          name: "ppt/slides/slide1.xml",
          content: slideXml(["A &amp; B", "1 &lt; 2", "&quot;quoted&quot;", "&#65;"]),
          deflate: true,
        },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      const md = r.markdown ?? "";
      expect(md).toContain("A & B");
      expect(md).toContain("1 < 2");
      expect(md).toContain('"quoted"');
      expect(md).toContain("A");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles a stored (uncompressed) slide entry (method=0)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-pptx-"));
    try {
      const path = join(dir, "stored.pptx");
      const buf = buildPptx([
        { name: "[Content_Types].xml", content: CONTENT_TYPES_XML },
        // No deflate flag = stored (compression method 0).
        { name: "ppt/slides/slide1.xml", content: slideXml(["Uncompressed text"]) },
      ]);
      writeFileSync(path, buf);
      const r = await extractPptxToMarkdown({ pptxPath: path });
      expect(r.ok).toBe(true);
      expect(r.slideCount).toBe(1);
      expect(r.markdown).toContain("Uncompressed text");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * docx-writer — minimal pure-Node Office Open XML (.docx) emitter.
 *
 * Promotes the `skills/anthropic-imports/docx-create.md` SCAFFOLD into
 * a real runtime path. Pairs with `src/tools/docx-processor.ts` (the
 * read path); this module is the WRITE path.
 *
 * SCOPE (intentionally small)
 *   - Headings (H1-H6, mapped to Word's built-in Heading{N} styles)
 *   - Plain paragraphs
 *   - Bulleted and numbered lists (single level)
 *   - Document metadata (title, author, subject, creator)
 *
 * NON-GOALS for this first cut: tables, inline images, headers/footers,
 * page breaks, themes. Those can be added incrementally — the ZIP +
 * Open XML scaffolding here is the hard part.
 *
 * IMPLEMENTATION
 *   A `.docx` is a ZIP archive containing a fixed-shape set of XML
 *   parts. We use only Node built-ins: `node:zlib` for deflate, manual
 *   ZIP local-file + central-directory record emission, and string
 *   concatenation for the XML. No NPM dependency is required.
 *
 * QUALITY BARS
 *   QB #6  honest stubs over silent success — `createDocxBuffer`
 *          throws on invalid input rather than emitting a corrupt file.
 *   QB #7  zero module-level state — every helper is pure.
 *   QB #13 zero `process.env` reads.
 */

import { deflateRawSync } from "node:zlib";

// ── Document model ────────────────────────────────────────

export type DocxBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] };

export interface DocxMetadata {
  readonly title?: string;
  readonly author?: string;
  readonly subject?: string;
  readonly creator?: string;
}

export interface DocxDocument {
  readonly metadata: DocxMetadata;
  readonly body: readonly DocxBlock[];
}

// ── XML escape ────────────────────────────────────────────

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ── Body XML ──────────────────────────────────────────────

function paragraphXml(text: string, style?: string, listId?: number): string {
  const styleXml = style ? `<w:pStyle w:val="${style}"/>` : "";
  const numXml =
    listId !== undefined
      ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${listId}"/></w:numPr>`
      : "";
  const props = styleXml || numXml ? `<w:pPr>${styleXml}${numXml}</w:pPr>` : "";
  return `<w:p>${props}<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

function blocksXml(blocks: readonly DocxBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "heading") {
      parts.push(paragraphXml(block.text, `Heading${block.level}`));
    } else if (block.kind === "paragraph") {
      parts.push(paragraphXml(block.text));
    } else {
      const listId = block.ordered ? 2 : 1;
      for (const item of block.items) {
        parts.push(paragraphXml(item, undefined, listId));
      }
    }
  }
  return parts.join("");
}

function documentXml(doc: DocxDocument): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${blocksXml(doc.body)}</w:body></w:document>`
  );
}

// ── Boilerplate parts ─────────────────────────────────────

const CONTENT_TYPES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
  `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
  `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
  `</Types>`;

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `</Relationships>`;

const DOC_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` +
  `</Relationships>`;

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  [1, 2, 3, 4, 5, 6]
    .map(
      (n) =>
        `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:rPr><w:b/></w:rPr></w:style>`,
    )
    .join("") +
  `</w:styles>`;

const NUMBERING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>` +
  `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
  `<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>` +
  `</w:numbering>`;

function corePropsXml(meta: DocxMetadata): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:title>${xmlEscape(meta.title ?? "")}</dc:title>` +
    `<dc:creator>${xmlEscape(meta.creator ?? meta.author ?? "")}</dc:creator>` +
    `<dc:subject>${xmlEscape(meta.subject ?? "")}</dc:subject>` +
    `<cp:lastModifiedBy>${xmlEscape(meta.author ?? "")}</cp:lastModifiedBy>` +
    `</cp:coreProperties>`
  );
}

// ── ZIP emission (PK 3.4 local + 1.2 central + 5.6 EOCD) ─

interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

// CRC-32 (IEEE 802.3) — table-driven, pure.
const CRC_TABLE: readonly number[] = (() => {
  const t = new Array<number>(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    const idx = (c ^ buf[i]!) & 0xff;
    const v = CRC_TABLE[idx] ?? 0;
    c = (c >>> 8) ^ v;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: readonly ZipEntry[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const compressed = deflateRawSync(entry.data);
    const useDeflate = compressed.length < entry.data.length;
    const stored = useDeflate ? compressed : entry.data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(entry.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(stored.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localOffset = offset;
    localChunks.push(localHeader, nameBuf, stored);
    offset += localHeader.length + nameBuf.length + stored.length;

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x21, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(stored.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);

    centralChunks.push(centralHeader, nameBuf);
  }

  const central = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, central, eocd]);
}

// ── Public API ────────────────────────────────────────────

function validate(doc: DocxDocument): void {
  if (!doc) throw new Error("docx: document is required");
  if (!Array.isArray(doc.body)) throw new Error("docx: body must be an array");
  for (const block of doc.body) {
    if (block.kind === "heading") {
      if (block.level < 1 || block.level > 6) {
        throw new Error(`docx: heading level out of range: ${block.level}`);
      }
    } else if (block.kind === "list") {
      if (!Array.isArray(block.items) || block.items.length === 0) {
        throw new Error("docx: list must have ≥1 items");
      }
    }
  }
}

/** Produce a valid `.docx` byte stream from the document model. */
export function createDocxBuffer(doc: DocxDocument): Buffer {
  validate(doc);
  const entries: readonly ZipEntry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES_XML, "utf-8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf-8") },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(DOC_RELS_XML, "utf-8") },
    { name: "word/document.xml", data: Buffer.from(documentXml(doc), "utf-8") },
    { name: "word/styles.xml", data: Buffer.from(STYLES_XML, "utf-8") },
    { name: "word/numbering.xml", data: Buffer.from(NUMBERING_XML, "utf-8") },
    { name: "docProps/core.xml", data: Buffer.from(corePropsXml(doc.metadata), "utf-8") },
  ];
  return buildZip(entries);
}

/**
 * Convenience: a minimal "smoke" document used for tests and quick
 * sanity checks. Public so test authors don't duplicate it.
 */
export function smokeDocument(): DocxDocument {
  return {
    metadata: { title: "Smoke", author: "wotann", creator: "wotann" },
    body: [
      { kind: "heading", level: 1, text: "Hello" },
      { kind: "paragraph", text: "WOTANN docx writer smoke test." },
      { kind: "list", ordered: false, items: ["alpha", "beta"] },
    ],
  };
}

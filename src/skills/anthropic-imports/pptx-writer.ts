/**
 * pptx-writer — minimum-viable pure-Node Office Open XML PresentationML
 * (.pptx) emitter.
 *
 * Promotes `skills/anthropic-imports/pptx-create.md` SCAFFOLD into a real
 * runtime path.
 *
 * SCOPE (intentionally small)
 *   - N slides, each with a title + body bullet list
 *   - Single slide layout (title + content)
 *   - Workbook metadata (title, author, creator)
 *
 * NON-GOALS: images, animations, charts, tables, multi-layout themes,
 * notes pane. Those can be added once the ZIP + PresentationML scaffolding
 * here is working.
 *
 * IMPLEMENTATION
 *   `.pptx` is a ZIP archive of XML parts under `ppt/`. We emit the
 *   minimum part set PowerPoint requires to recognize the file:
 *     - [Content_Types].xml  / _rels/.rels
 *     - ppt/presentation.xml + rels
 *     - ppt/slides/slide{N}.xml + rels
 *     - ppt/slideLayouts/slideLayout1.xml + rels
 *     - ppt/slideMasters/slideMaster1.xml + rels
 *     - ppt/theme/theme1.xml
 *     - docProps/core.xml
 *
 * QUALITY BARS
 *   QB #6  honest stubs over silent success.
 *   QB #7  zero module-level state.
 *   QB #13 zero `process.env` reads.
 */

import { deflateRawSync } from "node:zlib";
// Round 64 wire (zombie #25) — `summarizeDeck` + `DeckSummary` from
// ppt-generator.ts are now reachable through this writer. See bottom
// of file for the wrapper. Runtime cycle safe: ppt-generator uses
// `import type` for the types from this module, so importing the
// runtime function here does not create a runtime cycle.
import {
  summarizeDeck,
  type DeckSummary,
} from "../../intelligence/learning-platform/ppt-generator.js";

// ── Document model ────────────────────────────────────────

export interface PptxSlide {
  readonly title: string;
  readonly bullets: readonly string[];
}

export interface PptxMetadata {
  readonly title?: string;
  readonly author?: string;
  readonly creator?: string;
}

export interface PptxPresentation {
  readonly metadata: PptxMetadata;
  readonly slides: readonly PptxSlide[];
}

// ── XML escape ───────────────────────────────────────────

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ── Slide XML ────────────────────────────────────────────

function slideXml(slide: PptxSlide): string {
  const bulletParas = slide.bullets
    .map(
      (b) =>
        `<a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr>` +
        `<a:r><a:t>${xmlEscape(b)}</a:t></a:r></a:p>`,
    )
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr/>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>` +
    `<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr/>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/>` +
    `<a:p><a:r><a:t>${xmlEscape(slide.title)}</a:t></a:r></a:p>` +
    `</p:txBody>` +
    `</p:sp>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>` +
    `<p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr/>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/>${bulletParas}</p:txBody>` +
    `</p:sp>` +
    `</p:spTree></p:cSld></p:sld>`
  );
}

// ── Presentation + boilerplate XML ───────────────────────

function presentationXml(numSlides: number): string {
  const sldIds: string[] = [];
  for (let i = 0; i < numSlides; i++) {
    sldIds.push(`<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`);
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId${numSlides + 1}"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${sldIds.join("")}</p:sldIdLst>` +
    `<p:sldSz cx="9144000" cy="6858000"/>` +
    `<p:notesSz cx="6858000" cy="9144000"/>` +
    `</p:presentation>`
  );
}

function presentationRelsXml(numSlides: number): string {
  const rels: string[] = [];
  for (let i = 0; i < numSlides; i++) {
    rels.push(
      `<Relationship Id="rId${i + 1}" ` +
        `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" ` +
        `Target="slides/slide${i + 1}.xml"/>`,
    );
  }
  rels.push(
    `<Relationship Id="rId${numSlides + 1}" ` +
      `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" ` +
      `Target="slideMasters/slideMaster1.xml"/>`,
  );
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `${rels.join("")}` +
    `</Relationships>`
  );
}

const SLIDE_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" ` +
  `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" ` +
  `Target="../slideLayouts/slideLayout1.xml"/>` +
  `</Relationships>`;

const SLIDE_LAYOUT_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
  `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
  `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="obj"><p:cSld><p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>`;

const SLIDE_LAYOUT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" ` +
  `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" ` +
  `Target="../slideMasters/slideMaster1.xml"/>` +
  `</Relationships>`;

const SLIDE_MASTER_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
  `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
  `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr/></p:spTree></p:cSld>` +
  `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
  `</p:sldMaster>`;

const SLIDE_MASTER_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" ` +
  `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" ` +
  `Target="../slideLayouts/slideLayout1.xml"/>` +
  `<Relationship Id="rId2" ` +
  `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" ` +
  `Target="../theme/theme1.xml"/>` +
  `</Relationships>`;

const THEME_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="WotannTheme">` +
  `<a:themeElements>` +
  `<a:clrScheme name="default"><a:dk1><a:srgbClr val="000000"/></a:dk1>` +
  `<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>` +
  `<a:dk2><a:srgbClr val="333333"/></a:dk2>` +
  `<a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>` +
  `<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>` +
  `<a:accent2><a:srgbClr val="C0504D"/></a:accent2>` +
  `<a:accent3><a:srgbClr val="9BBB59"/></a:accent3>` +
  `<a:accent4><a:srgbClr val="8064A2"/></a:accent4>` +
  `<a:accent5><a:srgbClr val="4BACC6"/></a:accent5>` +
  `<a:accent6><a:srgbClr val="F79646"/></a:accent6>` +
  `<a:hlink><a:srgbClr val="0000FF"/></a:hlink>` +
  `<a:folHlink><a:srgbClr val="800080"/></a:folHlink>` +
  `</a:clrScheme>` +
  `<a:fontScheme name="default"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
  `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
  `<a:fmtScheme name="default"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
  `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
  `<a:lnStyleLst><a:ln/><a:ln/><a:ln/></a:lnStyleLst>` +
  `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
  `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>` +
  `</a:fmtScheme></a:themeElements></a:theme>`;

function contentTypesXml(numSlides: number): string {
  const slides: string[] = [];
  for (let i = 1; i <= numSlides; i++) {
    slides.push(
      `<Override PartName="/ppt/slides/slide${i}.xml" ` +
        `ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `${slides.join("")}` +
    `</Types>`
  );
}

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `</Relationships>`;

function corePropsXml(meta: PptxMetadata): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:title>${xmlEscape(meta.title ?? "")}</dc:title>` +
    `<dc:creator>${xmlEscape(meta.creator ?? meta.author ?? "")}</dc:creator>` +
    `<cp:lastModifiedBy>${xmlEscape(meta.author ?? "")}</cp:lastModifiedBy>` +
    `</cp:coreProperties>`
  );
}

// ── ZIP emission (shared shape) ──────────────────────────

interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}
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
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localOffset = offset;
    localChunks.push(local, nameBuf, stored);
    offset += local.length + nameBuf.length + stored.length;
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralChunks.push(central, nameBuf);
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

// ── Validation ───────────────────────────────────────────

function validate(presentation: PptxPresentation): void {
  if (!presentation) throw new Error("pptx: presentation is required");
  if (!Array.isArray(presentation.slides) || presentation.slides.length === 0) {
    throw new Error("pptx: at least one slide is required");
  }
  for (const slide of presentation.slides) {
    if (typeof slide.title !== "string") {
      throw new Error("pptx: slide title must be a string");
    }
    if (!Array.isArray(slide.bullets)) {
      throw new Error("pptx: slide bullets must be an array");
    }
  }
}

// ── Public API ───────────────────────────────────────────

/** Produce a valid `.pptx` byte stream from the presentation model. */
export function createPptxBuffer(presentation: PptxPresentation): Buffer {
  validate(presentation);
  const numSlides = presentation.slides.length;
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml(numSlides), "utf-8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf-8") },
    { name: "ppt/presentation.xml", data: Buffer.from(presentationXml(numSlides), "utf-8") },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: Buffer.from(presentationRelsXml(numSlides), "utf-8"),
    },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: Buffer.from(SLIDE_LAYOUT_XML, "utf-8") },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      data: Buffer.from(SLIDE_LAYOUT_RELS_XML, "utf-8"),
    },
    { name: "ppt/slideMasters/slideMaster1.xml", data: Buffer.from(SLIDE_MASTER_XML, "utf-8") },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      data: Buffer.from(SLIDE_MASTER_RELS_XML, "utf-8"),
    },
    { name: "ppt/theme/theme1.xml", data: Buffer.from(THEME_XML, "utf-8") },
    { name: "docProps/core.xml", data: Buffer.from(corePropsXml(presentation.metadata), "utf-8") },
  ];
  for (let i = 0; i < numSlides; i++) {
    entries.push({
      name: `ppt/slides/slide${i + 1}.xml`,
      data: Buffer.from(slideXml(presentation.slides[i]!), "utf-8"),
    });
    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: Buffer.from(SLIDE_RELS_XML, "utf-8"),
    });
  }
  return buildZip(entries);
}

/** Convenience: a minimal smoke presentation for tests / sanity checks. */
export function smokePptxPresentation(): PptxPresentation {
  return {
    metadata: { title: "Smoke", author: "wotann", creator: "wotann" },
    slides: [
      { title: "Welcome", bullets: ["alpha", "beta", "gamma"] },
      { title: "Conclusion", bullets: ["wrap-up"] },
    ],
  };
}

// ── Round 64 wire (zombie #25) — DeckSummary integration ─────────────
//
// `src/intelligence/learning-platform/ppt-generator.ts` exposes the
// `summarizeDeck()` function + `DeckSummary` type — a higher-level
// domain helper that reports slide count, bullet count, and whether
// metadata.title is set. Its zombie status was: no production
// importer outside its own tests.
//
// RESOLUTION: thin wrapper exposed here that calls `summarizeDeck()`
// and re-exports the `DeckSummary` type. Callers that want the buffer
// get the existing `createPptxBuffer()`; callers that want both get
// `createPptxBufferWithSummary()`. See top-of-file for the import.

export type { DeckSummary };

/**
 * Build a `.pptx` buffer AND return a structural summary in one call.
 * The summary uses ppt-generator's `summarizeDeck` so logs/UIs across
 * WOTANN show the same slide/bullet/metadata stats regardless of
 * which layer assembled the deck.
 */
export function createPptxBufferWithSummary(presentation: PptxPresentation): {
  readonly buffer: Buffer;
  readonly summary: DeckSummary;
} {
  const buffer = createPptxBuffer(presentation);
  const summary = summarizeDeck(presentation);
  return Object.freeze({ buffer, summary });
}

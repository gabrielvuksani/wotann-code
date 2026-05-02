/**
 * xlsx-writer — minimum-viable pure-Node Office Open XML SpreadsheetML
 * (.xlsx) emitter.
 *
 * Promotes `skills/anthropic-imports/xlsx-create.md` SCAFFOLD into a real
 * runtime path. Pairs with `src/tools/xlsx-processor.ts` (read path);
 * this module is the WRITE path.
 *
 * SCOPE (intentionally small)
 *   - One workbook with N named sheets
 *   - Cell types: number, string, boolean, formula
 *   - Inline strings (no shared-strings table — simpler, larger, but
 *     valid per the spec)
 *   - Workbook metadata (title, author, creator)
 *
 * NON-GOALS: cell styling/formats, conditional formatting, charts,
 * pivot tables, merged cells, frozen panes. Those can be added later
 * once the ZIP + Open XML scaffolding here is working.
 *
 * IMPLEMENTATION
 *   `.xlsx` is a ZIP archive containing a fixed-shape set of XML parts.
 *   We use Node `zlib` for deflate plus manual ZIP local-file +
 *   central-directory record emission. No NPM dep.
 *
 * QUALITY BARS
 *   QB #6  honest stubs over silent success — throws on invalid input
 *          rather than emitting a corrupt workbook.
 *   QB #7  zero module-level state.
 *   QB #13 zero `process.env` reads.
 */

import { deflateRawSync } from "node:zlib";

// ── Document model ────────────────────────────────────────

export type XlsxCell =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "formula"; readonly formula: string };

export interface XlsxSheet {
  /** 1..31 ASCII chars, no `[`, `]`, `*`, `?`, `:`, `\`, `/` per Excel. */
  readonly name: string;
  /** rows[i][j] -> cell at row i, column j. Empty cells use `null`. */
  readonly rows: readonly (readonly (XlsxCell | null)[])[];
}

export interface XlsxMetadata {
  readonly title?: string;
  readonly author?: string;
  readonly creator?: string;
}

export interface XlsxWorkbook {
  readonly metadata: XlsxMetadata;
  readonly sheets: readonly XlsxSheet[];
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

// ── Column letter (A, B, ..., Z, AA, AB ...) ────────────

function columnLetter(index: number): string {
  if (index < 0) throw new Error("xlsx: column index must be >= 0");
  let n = index;
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return letters;
}

// ── Sheet XML ────────────────────────────────────────────

function cellXml(cell: XlsxCell, ref: string): string {
  if (cell.kind === "number") {
    if (!Number.isFinite(cell.value)) {
      throw new Error(`xlsx: non-finite number at ${ref}`);
    }
    return `<c r="${ref}"><v>${cell.value}</v></c>`;
  }
  if (cell.kind === "boolean") {
    return `<c r="${ref}" t="b"><v>${cell.value ? 1 : 0}</v></c>`;
  }
  if (cell.kind === "formula") {
    return `<c r="${ref}"><f>${xmlEscape(cell.formula)}</f></c>`;
  }
  // inline string — no shared-strings table needed
  return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(cell.value)}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet): string {
  const rowParts: string[] = [];
  for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
    const row = sheet.rows[rIdx]!;
    const cellParts: string[] = [];
    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const cell = row[cIdx];
      if (cell === null || cell === undefined) continue;
      const ref = `${columnLetter(cIdx)}${rIdx + 1}`;
      cellParts.push(cellXml(cell, ref));
    }
    if (cellParts.length === 0) continue;
    rowParts.push(`<row r="${rIdx + 1}">${cellParts.join("")}</row>`);
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowParts.join("")}</sheetData>` +
    `</worksheet>`
  );
}

// ── Workbook XML ─────────────────────────────────────────

function workbookXml(workbook: XlsxWorkbook): string {
  const sheetTags = workbook.sheets
    .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${sheetTags}</sheets>` +
    `</workbook>`
  );
}

function workbookRelsXml(numSheets: number): string {
  const rels: string[] = [];
  for (let i = 0; i < numSheets; i++) {
    rels.push(
      `<Relationship Id="rId${i + 1}" ` +
        `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ` +
        `Target="worksheets/sheet${i + 1}.xml"/>`,
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `${rels.join("")}` +
    `</Relationships>`
  );
}

function contentTypesXml(numSheets: number): string {
  const overrides: string[] = [];
  overrides.push(
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`,
  );
  for (let i = 1; i <= numSheets; i++) {
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${i}.xml" ` +
        `ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
  }
  overrides.push(
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
  );
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `${overrides.join("")}` +
    `</Types>`
  );
}

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `</Relationships>`;

function corePropsXml(meta: XlsxMetadata): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
    `<dc:title>${xmlEscape(meta.title ?? "")}</dc:title>` +
    `<dc:creator>${xmlEscape(meta.creator ?? meta.author ?? "")}</dc:creator>` +
    `<cp:lastModifiedBy>${xmlEscape(meta.author ?? "")}</cp:lastModifiedBy>` +
    `</cp:coreProperties>`
  );
}

// ── ZIP emission (shared shape with docx-writer) ─────────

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

const FORBIDDEN_SHEET_CHARS = /[\\/:*?[\]]/;

function validate(workbook: XlsxWorkbook): void {
  if (!workbook) throw new Error("xlsx: workbook is required");
  if (!Array.isArray(workbook.sheets) || workbook.sheets.length === 0) {
    throw new Error("xlsx: at least one sheet is required");
  }
  const seen = new Set<string>();
  for (const sheet of workbook.sheets) {
    if (typeof sheet.name !== "string" || sheet.name.length === 0 || sheet.name.length > 31) {
      throw new Error(`xlsx: sheet name must be 1..31 chars: ${sheet.name}`);
    }
    if (FORBIDDEN_SHEET_CHARS.test(sheet.name)) {
      throw new Error(`xlsx: sheet name contains forbidden chars: ${sheet.name}`);
    }
    if (seen.has(sheet.name)) {
      throw new Error(`xlsx: duplicate sheet name: ${sheet.name}`);
    }
    seen.add(sheet.name);
    if (!Array.isArray(sheet.rows)) {
      throw new Error(`xlsx: rows must be an array on sheet ${sheet.name}`);
    }
  }
}

// ── Public API ───────────────────────────────────────────

/** Produce a valid `.xlsx` byte stream from the workbook model. */
export function createXlsxBuffer(workbook: XlsxWorkbook): Buffer {
  validate(workbook);
  const numSheets = workbook.sheets.length;
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml(numSheets), "utf-8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf-8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml(workbook), "utf-8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(workbookRelsXml(numSheets), "utf-8") },
    { name: "docProps/core.xml", data: Buffer.from(corePropsXml(workbook.metadata), "utf-8") },
  ];
  for (let i = 0; i < numSheets; i++) {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(sheetXml(workbook.sheets[i]!), "utf-8"),
    });
  }
  return buildZip(entries);
}

/** Convenience: a minimal smoke workbook for tests / sanity checks. */
export function smokeXlsxWorkbook(): XlsxWorkbook {
  return {
    metadata: { title: "Smoke", author: "wotann", creator: "wotann" },
    sheets: [
      {
        name: "Sheet1",
        rows: [
          [
            { kind: "string", value: "Name" },
            { kind: "string", value: "Score" },
          ],
          [
            { kind: "string", value: "alpha" },
            { kind: "number", value: 42 },
          ],
          [
            { kind: "string", value: "beta" },
            { kind: "formula", formula: "B2*2" },
          ],
        ],
      },
    ],
  };
}

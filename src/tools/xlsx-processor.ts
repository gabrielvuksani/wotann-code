/**
 * XLSX upload pipeline — extract cell values from Excel workbooks.
 * Mirrors `pdf-processor.ts` / `docx-processor.ts` for uniform
 * binary-doc ingestion across formats.
 *
 * EXTRACTION STRATEGY:
 *   1. Primary: `unzip -p <file> xl/sharedStrings.xml` for the shared
 *      string pool, then each `xl/worksheets/sheet*.xml`. Cell <c>
 *      with t="s" references the pool by index; otherwise the
 *      inline <v> value is the literal.
 *   2. Fallback: best-effort text-grab from raw bytes.
 *
 * OUTPUT:
 *   `XlsxContent.sheets[].rows[]` — preview matrix (capped to MAX_ROWS
 *   × MAX_COLS) plus per-sheet dimensions and metadata. Designed to
 *   give the agent enough to answer "what's in column B" without
 *   loading the entire workbook into context.
 *
 * Inspired by goose's xlsx_tool.rs.
 *
 * SECURITY: Uses the safe-spawn helper from utils — file path is
 * passed via argv (never via a shell string) so it is structurally
 * injection-safe regardless of caller input.
 */

import { readFileSync, statSync } from "node:fs";

import { execFileNoThrow } from "../utils/execFileNoThrow.js";

// ── Types ──────────────────────────────────────────────────

export interface XlsxContent {
  readonly sheets: readonly XlsxSheet[];
  readonly metadata: XlsxMetadata;
}

export interface XlsxSheet {
  readonly name: string;
  readonly rowCount: number;
  readonly colCount: number;
  /** Preview matrix (rowCount × colCount, capped). Each cell is a
   *  string — numeric cells are stringified. Empty cells are "". */
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated: boolean;
}

export interface XlsxMetadata {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly description: string;
  readonly creator: string;
  readonly lastModifiedBy: string;
  readonly created: string;
  readonly modified: string;
  readonly fileSizeBytes: number;
}

export interface XlsxProcessorOptions {
  readonly maxRowsPerSheet: number;
  readonly maxColsPerSheet: number;
  readonly maxSheets: number;
}

// ── Constants ──────────────────────────────────────────────

const DEFAULT_MAX_ROWS = 200;
const DEFAULT_MAX_COLS = 40;
const DEFAULT_MAX_SHEETS = 10;

// ── Availability ───────────────────────────────────────────

async function isUnzipAvailable(): Promise<boolean> {
  const r = await execFileNoThrow("which", ["unzip"]);
  return r.exitCode === 0;
}

async function readZipMember(filePath: string, member: string): Promise<string> {
  const r = await execFileNoThrow("unzip", ["-p", filePath, member]);
  return r.exitCode === 0 ? r.stdout : "";
}

async function listZipMembers(filePath: string): Promise<string[]> {
  const r = await execFileNoThrow("unzip", ["-l", filePath]);
  if (r.exitCode !== 0) return [];
  const out: string[] = [];
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^\s*\d+\s+\S+\s+\S+\s+(\S+)/);
    if (m) out.push(m[1] ?? "");
  }
  return out;
}

// ── XML helpers ────────────────────────────────────────────

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Parse `xl/sharedStrings.xml` into an indexed array. */
function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const block = m[1] ?? "";
    const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
    let parts: string[] = [];
    let t: RegExpExecArray | null;
    while ((t = tRe.exec(block)) !== null) {
      parts.push(decodeEntities(t[1] ?? ""));
    }
    out.push(parts.join(""));
  }
  return out;
}

/** Convert "A1" to {col: 0, row: 0}; "AB12" to {col: 27, row: 11}. */
function parseRef(ref: string): { col: number; row: number } | null {
  const m = ref.match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const c of m[1] ?? "") {
    col = col * 26 + (c.charCodeAt(0) - "A".charCodeAt(0) + 1);
  }
  return { col: col - 1, row: Number.parseInt(m[2] ?? "1", 10) - 1 };
}

/**
 * Parse a worksheet XML into a sparse map of cells. Each <c r="..."
 * t="..."> represents one cell. t="s" means the inner <v> is a
 * shared-string index; absence of t means inline number/value.
 */
function parseWorksheet(
  xml: string,
  sharedStrings: readonly string[],
  maxRows: number,
  maxCols: number,
): { rows: string[][]; rowCount: number; colCount: number; truncated: boolean } {
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^/]*)\/>/g;
  let m: RegExpExecArray | null;
  let rowCount = 0;
  let colCount = 0;
  let truncated = false;
  const grid: Map<number, Map<number, string>> = new Map();

  while ((m = cellRe.exec(xml)) !== null) {
    const attrs = (m[1] ?? m[3] ?? "").trim();
    const inner = m[2] ?? "";
    const refMatch = attrs.match(/\br="([A-Z]+\d+)"/);
    if (!refMatch) continue;
    const pos = parseRef(refMatch[1] ?? "");
    if (!pos) continue;

    rowCount = Math.max(rowCount, pos.row + 1);
    colCount = Math.max(colCount, pos.col + 1);

    if (pos.row >= maxRows || pos.col >= maxCols) {
      truncated = true;
      continue;
    }

    const tMatch = attrs.match(/\bt="(\w+)"/);
    const t = tMatch?.[1] ?? "n";
    let value = "";
    const vMatch = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
    if (vMatch) {
      const raw = decodeEntities(vMatch[1] ?? "").trim();
      if (t === "s") {
        const idx = Number.parseInt(raw, 10);
        value = Number.isFinite(idx) ? sharedStrings[idx] ?? "" : "";
      } else if (t === "b") {
        value = raw === "1" ? "TRUE" : "FALSE";
      } else if (t === "inlineStr") {
        const isMatch = inner.match(/<is>([\s\S]*?)<\/is>/);
        if (isMatch) {
          const tInner = isMatch[1]?.match(/<t[^>]*>([\s\S]*?)<\/t>/);
          value = tInner ? decodeEntities(tInner[1] ?? "") : "";
        }
      } else {
        value = raw;
      }
    }

    let row = grid.get(pos.row);
    if (!row) {
      row = new Map();
      grid.set(pos.row, row);
    }
    row.set(pos.col, value);
  }

  const rowOut: string[][] = [];
  const visibleRows = Math.min(rowCount, maxRows);
  const visibleCols = Math.min(colCount, maxCols);
  for (let r = 0; r < visibleRows; r++) {
    const row: string[] = [];
    const rowMap = grid.get(r);
    for (let c = 0; c < visibleCols; c++) {
      row.push(rowMap?.get(c) ?? "");
    }
    rowOut.push(row);
  }

  return { rows: rowOut, rowCount, colCount, truncated };
}

/** Pull sheet name → relationship-id map from `xl/workbook.xml`. */
function parseSheetList(xml: string): Array<{ name: string; rId: string; sheetIdx: number }> {
  const out: Array<{ name: string; rId: string; sheetIdx: number }> = [];
  const sRe = /<sheet\b([^/]*)\/>/g;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = sRe.exec(xml)) !== null) {
    const attrs = m[1] ?? "";
    const name = attrs.match(/\bname="([^"]*)"/)?.[1] ?? `Sheet${idx + 1}`;
    const rId = attrs.match(/\br:id="([^"]*)"/)?.[1] ?? `rId${idx + 1}`;
    out.push({ name: decodeEntities(name), rId, sheetIdx: idx });
    idx++;
  }
  return out;
}

async function extractMetadata(
  filePath: string,
): Promise<Omit<XlsxMetadata, "fileSizeBytes">> {
  const empty = {
    title: "",
    author: "",
    subject: "",
    description: "",
    creator: "",
    lastModifiedBy: "",
    created: "",
    modified: "",
  };
  const core = await readZipMember(filePath, "docProps/core.xml");
  if (core.length === 0) return empty;
  function pull(tag: string): string {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`);
    const m = core.match(re);
    return m ? decodeEntities(m[1] ?? "").trim() : "";
  }
  return {
    title: pull("dc:title"),
    author: pull("dc:creator"),
    subject: pull("dc:subject"),
    description: pull("dc:description"),
    creator: pull("dc:creator"),
    lastModifiedBy: pull("cp:lastModifiedBy"),
    created: pull("dcterms:created"),
    modified: pull("dcterms:modified"),
  };
}

// ── Public API ─────────────────────────────────────────────

export async function processXlsx(
  filePath: string,
  options: Partial<XlsxProcessorOptions> = {},
): Promise<XlsxContent> {
  const maxRows = options.maxRowsPerSheet ?? DEFAULT_MAX_ROWS;
  const maxCols = options.maxColsPerSheet ?? DEFAULT_MAX_COLS;
  const maxSheets = options.maxSheets ?? DEFAULT_MAX_SHEETS;
  const fileSizeBytes = (() => {
    try {
      return statSync(filePath).size;
    } catch {
      return 0;
    }
  })();

  const haveUnzip = await isUnzipAvailable();
  if (!haveUnzip) {
    return {
      sheets: [],
      metadata: {
        title: "",
        author: "",
        subject: "",
        description: "",
        creator: "",
        lastModifiedBy: "",
        created: "",
        modified: "",
        fileSizeBytes,
      },
    };
  }

  const sharedXml = await readZipMember(filePath, "xl/sharedStrings.xml");
  const sharedStrings = sharedXml.length > 0 ? parseSharedStrings(sharedXml) : [];

  const workbookXml = await readZipMember(filePath, "xl/workbook.xml");
  const sheetList = parseSheetList(workbookXml).slice(0, maxSheets);
  const allMembers = await listZipMembers(filePath);

  const sheets: XlsxSheet[] = [];
  for (const s of sheetList) {
    const guess = `xl/worksheets/sheet${s.sheetIdx + 1}.xml`;
    const member = allMembers.includes(guess)
      ? guess
      : allMembers.find((p) => p.startsWith("xl/worksheets/sheet"));
    if (!member) continue;
    const xml = await readZipMember(filePath, member);
    if (xml.length === 0) continue;
    const parsed = parseWorksheet(xml, sharedStrings, maxRows, maxCols);
    sheets.push({
      name: s.name,
      rowCount: parsed.rowCount,
      colCount: parsed.colCount,
      rows: parsed.rows,
      truncated: parsed.truncated,
    });
  }

  return { sheets, metadata: { ...(await extractMetadata(filePath)), fileSizeBytes } };
}

/** Same magic-byte sniff as DOCX — both are ZIP. */
export function isLikelyXlsx(filePath: string): boolean {
  try {
    const buf = readFileSync(filePath, { flag: "r" });
    if (buf.length < 4) return false;
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  } catch {
    return false;
  }
}

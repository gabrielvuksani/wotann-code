/**
 * markitdown-xlsx — pure-Node XLSX → markdown converter.
 *
 * Port of microsoft/markitdown's `_xlsx_converter.py`. Upstream uses
 * pandas read_excel plus markdownify; we go direct: parse the OOXML
 * SpreadsheetML structure to emit a markdown pipe table per sheet.
 *
 * EXTRACTION STRATEGY:
 *   1. Open the .xlsx as a ZIP.
 *   2. Read `xl/workbook.xml` to enumerate sheets (id + display name).
 *   3. Read `xl/sharedStrings.xml` (optional) — shared string table.
 *   4. For each sheet, read `xl/worksheets/sheetN.xml` and walk rows
 *      (the row tag with its inner cell tags). For shared-string
 *      cells (t equal to "s"), index into the shared string table;
 *      for inline strings (t equal to "inlineStr"), pull the is/t
 *      text; for numbers, use the raw v value.
 *   5. Emit a markdown pipe table per sheet, prefixed with a heading.
 *
 * QB#6 honest: every failure returns the result discriminated union.
 * QB#7 stateless: no module globals.
 * No external dependencies — node:fs/promises + zip util only.
 */

import { readFile } from "node:fs/promises";
import {
  decodeXmlEntities,
  readZipCentralDirectory,
  readZipEntryBytes,
  type ZipEntry,
} from "./markitdown-zip-util.js";

// ── Public types ───────────────────────────────────────────────

export interface XlsxSheet {
  readonly name: string;
  readonly rowCount: number;
  readonly colCount: number;
}

export interface XlsxConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly sheets: readonly XlsxSheet[];
}

export interface XlsxConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type XlsxConvertResult = XlsxConvertOk | XlsxConvertErr;

// ── Shared string table ─────────────────────────────────────────

/**
 * Pull the ordered list of shared strings. SpreadsheetML stores text
 * cells as indices into this table; each si (string item) can hold
 * either a single t or multiple r/t rich-text runs that get
 * concatenated.
 */
function parseSharedStrings(xml: string | null): readonly string[] {
  if (!xml) return [];
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const body = m[1];
    if (!body) {
      out.push("");
      continue;
    }
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    const parts: string[] = [];
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(body)) !== null) {
      if (tm[1] !== undefined) parts.push(decodeXmlEntities(tm[1]));
    }
    out.push(parts.join(""));
  }
  return out;
}

// ── Sheet enumeration ─────────────────────────────────────────

/**
 * Each sheet element in workbook.xml carries the visible name and a
 * sheet id. The actual file path is xl/worksheets/sheet{N}.xml where
 * N is the 1-based index in document order.
 */
function parseSheetList(workbookXml: string): readonly { readonly name: string }[] {
  const out: { name: string }[] = [];
  const re = /<sheet\b[^>]*\bname="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(workbookXml)) !== null) {
    if (m[1] !== undefined) out.push({ name: m[1] });
  }
  return out;
}

// ── Cell-reference → 0-based column index ─────────────────────

/**
 * Convert an A1-style reference to a 0-based column index.
 * Example: "A" -> 0, "Z" -> 25, "AA" -> 26.
 */
function columnIndexFromRef(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    if (ch >= "A" && ch <= "Z") {
      n = n * 26 + (ch.charCodeAt(0) - 64);
    } else {
      break;
    }
  }
  return Math.max(0, n - 1);
}

// ── Sheet walk ────────────────────────────────────────────────

/**
 * Pull a 2-D array of cell values from a worksheet XML.
 * Cell value resolution:
 *   - t equal to "s"          → shared strings table index (0-based)
 *   - t equal to "inlineStr"  → inline is/t
 *   - otherwise               → raw v as a string
 */
function readSheetCells(
  worksheetXml: string,
  sharedStrings: readonly string[],
): { readonly rows: ReadonlyArray<readonly string[]>; readonly maxCol: number } {
  const rows: string[][] = [];
  let maxCol = 0;
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(worksheetXml)) !== null) {
    const rowBody = rm[2];
    if (!rowBody) continue;
    const cells: string[] = [];
    const cellRe = /<c\b([^/>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const attrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const colIdx =
        refMatch && refMatch[1] !== undefined ? columnIndexFromRef(refMatch[1]) : cells.length;
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch && typeMatch[1] !== undefined ? typeMatch[1] : "n";
      let value = "";
      if (cellType === "inlineStr") {
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        const parts: string[] = [];
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) {
          if (tm[1] !== undefined) parts.push(decodeXmlEntities(tm[1]));
        }
        value = parts.join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vMatch && vMatch[1] !== undefined) {
          const raw = decodeXmlEntities(vMatch[1]);
          if (cellType === "s") {
            const idx = Number.parseInt(raw, 10);
            value =
              Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length
                ? (sharedStrings[idx] ?? "")
                : "";
          } else {
            value = raw;
          }
        }
      }
      while (cells.length < colIdx) cells.push("");
      cells.push(value);
      if (cells.length > maxCol) maxCol = cells.length;
    }
    rows.push(cells);
  }
  return { rows, maxCol };
}

// ── Pipe-table render ─────────────────────────────────────────

function renderSheetMarkdown(rows: ReadonlyArray<readonly string[]>, colCount: number): string {
  if (rows.length === 0 || colCount === 0) return "";
  const padRow = (r: readonly string[]): string => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    const escaped = padded.map((v) => v.replace(/\|/g, "\\|").replace(/\n/g, " "));
    return `| ${escaped.join(" | ")} |`;
  };
  const lines: string[] = [];
  lines.push(padRow(rows[0] ?? []));
  lines.push(`| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`);
  for (let i = 1; i < rows.length; i++) lines.push(padRow(rows[i] ?? []));
  return lines.join("\n");
}

// ── Public API ─────────────────────────────────────────────────

export async function convertXlsxToMarkdown(xlsxPath: string): Promise<XlsxConvertResult> {
  if (!xlsxPath || xlsxPath.length === 0) {
    return { ok: false, error: "xlsxPath is required" };
  }
  let buf: Buffer;
  try {
    buf = await readFile(xlsxPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read XLSX: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return convertXlsxBufferToMarkdown(buf);
}

export function convertXlsxBufferToMarkdown(buf: Buffer): XlsxConvertResult {
  let cd: readonly ZipEntry[];
  try {
    cd = readZipCentralDirectory(buf);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const byName = new Map<string, ZipEntry>();
  for (const e of cd) byName.set(e.name, e);

  const workbookEntry = byName.get("xl/workbook.xml");
  if (!workbookEntry) {
    return { ok: false, error: "not a valid XLSX: xl/workbook.xml missing" };
  }
  let workbookXml: string;
  try {
    workbookXml = readZipEntryBytes(buf, workbookEntry).toString("utf-8");
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const sharedEntry = byName.get("xl/sharedStrings.xml");
  let sharedXml: string | null = null;
  if (sharedEntry) {
    try {
      sharedXml = readZipEntryBytes(buf, sharedEntry).toString("utf-8");
    } catch {
      sharedXml = null;
    }
  }
  const sharedStrings = parseSharedStrings(sharedXml);

  const sheetList = parseSheetList(workbookXml);
  if (sheetList.length === 0) {
    return { ok: false, error: "XLSX contains no sheets" };
  }

  const sheets: XlsxSheet[] = [];
  const sections: string[] = [];

  for (let i = 0; i < sheetList.length; i++) {
    const sheetName = sheetList[i]?.name ?? `Sheet${i + 1}`;
    const sheetEntry = byName.get(`xl/worksheets/sheet${i + 1}.xml`);
    if (!sheetEntry) {
      sheets.push({ name: sheetName, rowCount: 0, colCount: 0 });
      sections.push(`## Sheet: ${sheetName}\n_(empty)_`);
      continue;
    }
    let sheetXml: string;
    try {
      sheetXml = readZipEntryBytes(buf, sheetEntry).toString("utf-8");
    } catch (err) {
      sheets.push({ name: sheetName, rowCount: 0, colCount: 0 });
      sections.push(
        `## Sheet: ${sheetName}\n_(failed to read: ${err instanceof Error ? err.message : String(err)})_`,
      );
      continue;
    }
    const { rows, maxCol } = readSheetCells(sheetXml, sharedStrings);
    sheets.push({ name: sheetName, rowCount: rows.length, colCount: maxCol });
    const table = renderSheetMarkdown(rows, maxCol);
    sections.push(`## Sheet: ${sheetName}\n_${rows.length} row(s) x ${maxCol} col(s)_\n\n${table}`);
  }

  return {
    ok: true,
    markdown: sections.join("\n\n"),
    sheets,
  };
}

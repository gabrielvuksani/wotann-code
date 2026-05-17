/**
 * markitdown-docx — pure-Node DOCX → markdown converter.
 *
 * Port of microsoft/markitdown's `_docx_converter.py`. The upstream uses
 * `mammoth.convert_to_html()` + `markdownify`; we go direct: parse
 * `word/document.xml` and emit markdown for paragraphs, headings,
 * lists, and tables.
 *
 * EXTRACTION STRATEGY:
 *   1. Open the .docx as a ZIP. Read `word/document.xml` (mandatory)
 *      and `word/styles.xml` (optional, for heading-level mapping).
 *   2. Walk `<w:body>` children. Each `<w:p>` is a paragraph; each
 *      `<w:tbl>` is a table.
 *   3. Inside a paragraph: collect `<w:t>` runs and detect the
 *      paragraph's style. Heading styles (`Heading1` … `Heading6`) map
 *      to `#` markdown. List paragraphs (`<w:numPr>`) get `-` prefix.
 *   4. Inside a table: each `<w:tr>` is a row, each `<w:tc>` a cell.
 *      Emit a standard markdown pipe table.
 *
 * The output is intentionally light — markitdown's full HTML pipeline
 * preserves inline formatting (bold/italic/links). We emit clean text
 * suitable for RAG / search / display, which is the actual downstream
 * use in WOTANN.
 *
 * QB#6 honest: every failure path returns the result discriminated union.
 * QB#7 stateless: no module globals.
 * No external dependencies — `node:fs/promises` + zip util only.
 */

import { readFile } from "node:fs/promises";
import {
  decodeXmlEntities,
  readZipCentralDirectory,
  readZipEntryBytes,
} from "./markitdown-zip-util.js";

// ── Public types ───────────────────────────────────────────────

export interface DocxConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly paragraphCount: number;
  readonly tableCount: number;
}

export interface DocxConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type DocxConvertResult = DocxConvertOk | DocxConvertErr;

// ── Style → heading-level mapping ───────────────────────────────

/**
 * Extract `<w:style w:styleId="Heading1">` heading mapping from styles.xml.
 * Falls back to the convention `Heading{N}` if styles.xml is absent or
 * does not define explicit `<w:outlineLvl>` values.
 */
function parseStyleMap(stylesXml: string | null): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  if (!stylesXml) return out;
  const styleRe = /<w:style\b[^>]*\bw:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g;
  let m: RegExpExecArray | null;
  while ((m = styleRe.exec(stylesXml)) !== null) {
    const id = m[1];
    const body = m[2];
    if (!id || !body) continue;
    const lvl = /<w:outlineLvl\s+w:val="(\d+)"/.exec(body);
    if (lvl && lvl[1] !== undefined) {
      const n = Number.parseInt(lvl[1], 10);
      if (Number.isFinite(n) && n >= 0 && n < 9) out.set(id, n + 1);
    }
  }
  return out;
}

function headingLevelForStyle(
  styleId: string | null,
  styleMap: ReadonlyMap<string, number>,
): number | null {
  if (!styleId) return null;
  const fromMap = styleMap.get(styleId);
  if (typeof fromMap === "number") return Math.min(fromMap, 6);
  const m = /^Heading(\d)$/i.exec(styleId);
  if (m && m[1] !== undefined) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 6) return n;
  }
  return null;
}

// ── XML walk ───────────────────────────────────────────────────

/**
 * Pull text runs and the paragraph style from a w:p block.
 *
 * Word's run model is w:r containing w:t (text) and w:br/ (line break).
 * The paragraph's style id lives at w:pPr / w:pStyle w:val. Numbered or
 * bulleted lists carry w:numPr.
 */
function parseParagraph(xml: string): {
  readonly text: string;
  readonly styleId: string | null;
  readonly isList: boolean;
} {
  const styleMatch = /<w:pStyle\s+w:val="([^"]+)"/.exec(xml);
  const isList = /<w:numPr\b/.test(xml);
  const runRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:br\s*\/>|<w:tab\s*\/>/g;
  const pieces: string[] = [];
  let mm: RegExpExecArray | null;
  while ((mm = runRe.exec(xml)) !== null) {
    if (mm[0].startsWith("<w:br")) pieces.push("\n");
    else if (mm[0].startsWith("<w:tab")) pieces.push("\t");
    else if (mm[1] !== undefined) pieces.push(decodeXmlEntities(mm[1]));
  }
  return {
    text: pieces.join("").trim(),
    styleId: styleMatch && styleMatch[1] !== undefined ? styleMatch[1] : null,
    isList,
  };
}

/**
 * Render a w:tbl block as a markdown pipe table. The first row is
 * the header; pipes inside cells are escaped.
 */
function parseTable(xml: string): string {
  const rows: string[][] = [];
  const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowBody = rm[1];
    if (!rowBody) continue;
    const cells: string[] = [];
    const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const cellBody = cm[1];
      if (!cellBody) {
        cells.push("");
        continue;
      }
      const tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
      const parts: string[] = [];
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(cellBody)) !== null) {
        if (tm[1] !== undefined) parts.push(decodeXmlEntities(tm[1]));
      }
      cells.push(parts.join(" ").replace(/\|/g, "\\|").trim());
    }
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const lines: string[] = [];
  const padRow = (r: readonly string[]): string => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };
  lines.push(padRow(rows[0] ?? []));
  lines.push(`| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`);
  for (let i = 1; i < rows.length; i++) lines.push(padRow(rows[i] ?? []));
  return lines.join("\n");
}

// ── Block walk over w:body ─────────────────────────────────────

/**
 * Walk the top-level children of w:body in document order. Each w:p or
 * w:tbl is emitted as its own block. Order is preserved so the resulting
 * markdown matches the document's reading flow.
 */
function walkBody(
  bodyXml: string,
  styleMap: ReadonlyMap<string, number>,
): {
  readonly markdown: string;
  readonly paragraphCount: number;
  readonly tableCount: number;
} {
  const blocks: string[] = [];
  let paragraphCount = 0;
  let tableCount = 0;
  const re = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyXml)) !== null) {
    if (m[1] !== undefined) {
      paragraphCount++;
      const p = parseParagraph(m[1]);
      if (p.text.length === 0) {
        blocks.push("");
        continue;
      }
      const lvl = headingLevelForStyle(p.styleId, styleMap);
      if (lvl !== null) {
        blocks.push(`${"#".repeat(lvl)} ${p.text}`);
      } else if (p.isList) {
        blocks.push(`- ${p.text}`);
      } else {
        blocks.push(p.text);
      }
    } else if (m[2] !== undefined) {
      tableCount++;
      const table = parseTable(m[2]);
      if (table.length > 0) blocks.push(table);
    }
  }
  const collapsed: string[] = [];
  let prevBlank = false;
  for (const b of blocks) {
    const isBlank = b.length === 0;
    if (isBlank && prevBlank) continue;
    collapsed.push(b);
    prevBlank = isBlank;
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === "") collapsed.pop();
  return {
    markdown: collapsed.join("\n\n"),
    paragraphCount,
    tableCount,
  };
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Convert a DOCX file to markdown. Stateless. Returns a discriminated
 * union — never throws.
 */
export async function convertDocxToMarkdown(docxPath: string): Promise<DocxConvertResult> {
  if (!docxPath || docxPath.length === 0) {
    return { ok: false, error: "docxPath is required" };
  }
  let buf: Buffer;
  try {
    buf = await readFile(docxPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read DOCX: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return convertDocxBufferToMarkdown(buf);
}

/**
 * Convert a DOCX buffer to markdown. Exposed separately so tests can
 * inject in-memory ZIP fixtures without round-tripping through the
 * filesystem.
 */
export function convertDocxBufferToMarkdown(buf: Buffer): DocxConvertResult {
  let entries: readonly { readonly name: string }[];
  const entryMap = new Map<string, Buffer>();
  try {
    const cd = readZipCentralDirectory(buf);
    entries = cd;
    for (const entry of cd) {
      if (entry.name === "word/document.xml" || entry.name === "word/styles.xml") {
        entryMap.set(entry.name, readZipEntryBytes(buf, entry));
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const docBytes = entryMap.get("word/document.xml");
  if (!docBytes) {
    return {
      ok: false,
      error: `not a valid DOCX: word/document.xml missing (saw ${entries.length} entries)`,
    };
  }

  const documentXml = docBytes.toString("utf-8");
  const stylesXml = entryMap.get("word/styles.xml")?.toString("utf-8") ?? null;
  const styleMap = parseStyleMap(stylesXml);

  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(documentXml);
  const bodyXml = bodyMatch && bodyMatch[1] !== undefined ? bodyMatch[1] : documentXml;

  const walk = walkBody(bodyXml, styleMap);
  return {
    ok: true,
    markdown: walk.markdown,
    paragraphCount: walk.paragraphCount,
    tableCount: walk.tableCount,
  };
}

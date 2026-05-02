/**
 * pdf-writer — minimal pure-Node PDF emitter.
 *
 * Promotes `skills/anthropic-imports/pdf-create.md` SCAFFOLD into a real
 * runtime path. Pairs with `src/tools/pdf-processor.ts` (the read path);
 * this module is the WRITE path.
 *
 * SCOPE (intentionally small)
 *   - Title-style heading (rendered with built-in Helvetica-Bold)
 *   - Plain-text paragraphs (Helvetica)
 *   - Multi-page output: text that overflows a page wraps to a new page
 *   - Document metadata (title, author, subject, creator)
 *
 * NON-GOALS for this first cut: images, tables, hyperlinks, embedded TTF
 * fonts, page numbering, headers/footers. We use only the 14 built-in
 * standard PDF fonts (Helvetica + Helvetica-Bold) so the file stays
 * tiny and viewers across platforms render predictably.
 *
 * IMPLEMENTATION
 *   A PDF is a flat catalog of indirect objects + a `xref` cross-ref
 *   table + a trailer. We emit:
 *     - Object 1: Catalog
 *     - Object 2: Pages
 *     - Object 3..(2+N): Page objects
 *     - Object (3+N)..: Page-content streams
 *     - Object (last-2): Helvetica font
 *     - Object (last-1): Helvetica-Bold font
 *     - Object (last):   Document Info dictionary
 *
 *   Coordinates are in PDF "user space" — 1 unit = 1/72 inch. Origin is
 *   bottom-left. Letter-size page = 612 x 792 user units.
 *
 * QUALITY BARS
 *   QB #6  honest stubs over silent success — `createPdfBuffer` throws on
 *          invalid input rather than emitting a corrupt file.
 *   QB #7  zero module-level state — every helper is pure.
 *   QB #13 zero `process.env` reads.
 *
 * Ref: PDF 1.7 spec, ISO 32000-1, sections 7.3 (objects), 7.5 (file
 * structure), 9.x (text rendering).
 */

// ── Document model ────────────────────────────────────────

export type PdfBlock =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string };

export interface PdfMetadata {
  readonly title?: string;
  readonly author?: string;
  readonly subject?: string;
  readonly creator?: string;
}

export interface PdfDocument {
  readonly metadata: PdfMetadata;
  readonly body: readonly PdfBlock[];
}

// ── Page geometry (US Letter at 72 dpi) ──────────────────

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN_LEFT = 72;
const MARGIN_TOP = 720; // 792 - 72
const MARGIN_BOTTOM = 72;
const HEADING_SIZE = 18;
const HEADING_LINE_HEIGHT = 24;
const BODY_SIZE = 12;
const BODY_LINE_HEIGHT = 16;
// Approximate glyphs-per-line at 12pt Helvetica at 0.5 em = ~75 chars.
const MAX_CHARS_PER_LINE = 75;

// ── PDF text escape ──────────────────────────────────────

/**
 * Escape a UTF-8 string for inclusion inside a PDF "()" literal.
 * PDF literal strings need `\\`, `\(`, `\)` escaped. We also fold any
 * non-printable / non-ASCII byte to a `?` — built-in Helvetica is
 * WinAnsi-encoded and won't render multibyte UTF-8 anyway. A future
 * version embedding a TTF font would replace this with proper CID
 * encoding.
 */
function escapePdfString(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32 || code > 126) {
      out += "?";
      continue;
    }
    const ch = s[i]!;
    if (ch === "(" || ch === ")" || ch === "\\") {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

// ── Word wrap ────────────────────────────────────────────

function wrapLine(text: string, maxChars: number): readonly string[] {
  if (text.length <= maxChars) return [text];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

// ── Page layout ──────────────────────────────────────────

interface RenderedLine {
  readonly font: "F1" | "F2";
  readonly size: number;
  readonly text: string;
}

interface PageContent {
  readonly lines: readonly RenderedLine[];
}

function layoutPages(doc: PdfDocument): readonly PageContent[] {
  const pages: PageContent[] = [];
  let current: RenderedLine[] = [];
  let y = MARGIN_TOP;

  const flush = (): void => {
    if (current.length > 0) {
      pages.push({ lines: current });
      current = [];
      y = MARGIN_TOP;
    }
  };

  for (const block of doc.body) {
    if (block.kind === "heading") {
      const wrapped = wrapLine(block.text, MAX_CHARS_PER_LINE);
      for (const line of wrapped) {
        if (y - HEADING_LINE_HEIGHT < MARGIN_BOTTOM) {
          flush();
        }
        current.push({ font: "F2", size: HEADING_SIZE, text: line });
        y -= HEADING_LINE_HEIGHT;
      }
      // Trailing gap after heading.
      y -= 6;
    } else {
      const wrapped = wrapLine(block.text, MAX_CHARS_PER_LINE);
      for (const line of wrapped) {
        if (y - BODY_LINE_HEIGHT < MARGIN_BOTTOM) {
          flush();
        }
        current.push({ font: "F1", size: BODY_SIZE, text: line });
        y -= BODY_LINE_HEIGHT;
      }
      y -= 4;
    }
  }
  flush();
  if (pages.length === 0) {
    pages.push({ lines: [] });
  }
  return pages;
}

// ── Content stream ───────────────────────────────────────

function pageContentStream(page: PageContent): string {
  if (page.lines.length === 0) return "BT\nET\n";
  const parts: string[] = ["BT"];
  let cursorY = MARGIN_TOP;
  for (const line of page.lines) {
    const lineHeight = line.size === HEADING_SIZE ? HEADING_LINE_HEIGHT : BODY_LINE_HEIGHT;
    parts.push(`/${line.font} ${line.size} Tf`);
    parts.push(`1 0 0 1 ${MARGIN_LEFT} ${cursorY} Tm`);
    parts.push(`(${escapePdfString(line.text)}) Tj`);
    cursorY -= lineHeight;
  }
  parts.push("ET");
  return parts.join("\n") + "\n";
}

// ── Object emission ──────────────────────────────────────

interface PdfObject {
  readonly id: number;
  readonly body: string;
}

function emitPdf(doc: PdfDocument): Buffer {
  const pages = layoutPages(doc);
  const numPages = pages.length;
  const pageObjStart = 3;
  const contentObjStart = pageObjStart + numPages;
  const fontF1Id = contentObjStart + numPages;
  const fontF2Id = fontF1Id + 1;
  const infoId = fontF2Id + 1;

  const objects: PdfObject[] = [];
  objects.push({ id: 1, body: `<< /Type /Catalog /Pages 2 0 R >>` });

  const kids = Array.from({ length: numPages }, (_, i) => `${pageObjStart + i} 0 R`).join(" ");
  objects.push({
    id: 2,
    body: `<< /Type /Pages /Kids [ ${kids} ] /Count ${numPages} >>`,
  });

  for (let i = 0; i < numPages; i++) {
    const pageId = pageObjStart + i;
    const contentId = contentObjStart + i;
    objects.push({
      id: pageId,
      body:
        `<< /Type /Page /Parent 2 0 R ` +
        `/MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /Font << /F1 ${fontF1Id} 0 R /F2 ${fontF2Id} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`,
    });
  }

  for (let i = 0; i < numPages; i++) {
    const stream = pageContentStream(pages[i]!);
    objects.push({
      id: contentObjStart + i,
      body: `<< /Length ${Buffer.byteLength(stream, "utf-8")} >>\nstream\n${stream}endstream`,
    });
  }

  objects.push({
    id: fontF1Id,
    body: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`,
  });
  objects.push({
    id: fontF2Id,
    body: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`,
  });

  const meta = doc.metadata;
  const infoEntries: string[] = [];
  if (meta.title !== undefined) infoEntries.push(`/Title (${escapePdfString(meta.title)})`);
  if (meta.author !== undefined) infoEntries.push(`/Author (${escapePdfString(meta.author)})`);
  if (meta.subject !== undefined) infoEntries.push(`/Subject (${escapePdfString(meta.subject)})`);
  if (meta.creator !== undefined) infoEntries.push(`/Creator (${escapePdfString(meta.creator)})`);
  infoEntries.push(`/Producer (WOTANN-pdf-writer)`);
  objects.push({
    id: infoId,
    body: `<< ${infoEntries.join(" ")} >>`,
  });

  return assembleFile(objects, infoId);
}

function assembleFile(objects: readonly PdfObject[], infoId: number): Buffer {
  const header = "%PDF-1.4\n%âãÏÓ\n";
  const headerBytes = Buffer.from(header, "binary");
  const offsets = new Map<number, number>();
  const body: Buffer[] = [headerBytes];
  let position = headerBytes.length;

  for (const obj of objects) {
    offsets.set(obj.id, position);
    const txt = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    const buf = Buffer.from(txt, "utf-8");
    body.push(buf);
    position += buf.length;
  }

  const xrefOffset = position;
  const numEntries = objects.length + 1;
  let xref = `xref\n0 ${numEntries}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    const off = offsets.get(i) ?? 0;
    xref += `${off.toString().padStart(10, "0")} 00000 n \n`;
  }
  body.push(Buffer.from(xref, "utf-8"));

  const trailer =
    `trailer\n<< /Size ${numEntries} /Root 1 0 R /Info ${infoId} 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  body.push(Buffer.from(trailer, "utf-8"));
  return Buffer.concat(body);
}

// ── Validation ───────────────────────────────────────────

function validate(doc: PdfDocument): void {
  if (!doc) throw new Error("pdf: document is required");
  if (!Array.isArray(doc.body)) throw new Error("pdf: body must be an array");
  for (const block of doc.body) {
    if (block.kind !== "heading" && block.kind !== "paragraph") {
      throw new Error(`pdf: unknown block kind: ${(block as { kind: string }).kind}`);
    }
    if (typeof block.text !== "string") {
      throw new Error("pdf: block text must be a string");
    }
  }
}

// ── Public API ───────────────────────────────────────────

/** Produce a valid `.pdf` byte stream from the document model. */
export function createPdfBuffer(doc: PdfDocument): Buffer {
  validate(doc);
  return emitPdf(doc);
}

/** Convenience: a minimal smoke document for tests / sanity checks. */
export function smokePdfDocument(): PdfDocument {
  return {
    metadata: { title: "Smoke", author: "wotann", creator: "wotann" },
    body: [
      { kind: "heading", text: "Hello" },
      { kind: "paragraph", text: "WOTANN pdf writer smoke test." },
    ],
  };
}

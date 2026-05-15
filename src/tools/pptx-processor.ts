/**
 * pptx-processor — pure-Node PowerPoint → markdown extractor.
 *
 * Closes the only honest stub in markitdown-bridge.ts: prior to this,
 * `.pptx` returned `{ok:false, error:"requires python:markitdown"}`. PPTX
 * is fundamentally a zip-of-XML (Office Open XML / OPC), so we can
 * pull slide text, speaker notes, and image references with zero
 * external dependencies — just `node:zlib` and a minimal central-
 * directory ZIP reader.
 *
 * EXTRACTION STRATEGY:
 *   1. Read the file into memory (PPTX files are typically <10 MB).
 *   2. Locate the End of Central Directory Record (EOCD) by scanning
 *      the last ~64 KB backwards for the 0x06054b50 signature.
 *   3. Walk Central Directory entries (signature 0x02014b50). For each
 *      entry whose name matches our slide/notes/media filter, parse the
 *      Local File Header (0x04034b50) at its offset, then decompress
 *      the payload via `zlib.inflateRawSync` (method=8) or use as-is
 *      (method=0 / stored).
 *   4. For slide XML (`ppt/slides/slide{N}.xml`), pull `<a:t>` text
 *      runs in document order and detect `<p:pic>` elements for image
 *      markers. For notes (`ppt/notesSlides/notesSlide{N}.xml`), pull
 *      `<a:t>` text. For media (`ppt/media/*`), only count.
 *   5. Cross-reference slides → notes via numeric matching:
 *      `slide{N}.xml` → `notesSlide{N}.xml` (PowerPoint's default).
 *
 * QB#6 honest stubs: a malformed or missing file returns
 *   `{ok:false, error}` — never silent empty success.
 * QB#7 per-call state: stateless. No caches.
 * NO new dependencies — `node:fs` and `node:zlib` only.
 */

import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

// ── Public types ───────────────────────────────────────────────────────

export interface PptxExtractRequest {
  readonly pptxPath: string;
}

export interface PptxExtractResult {
  readonly ok: boolean;
  readonly markdown?: string;
  readonly slideCount?: number;
  readonly mediaCount?: number;
  readonly notesCount?: number;
  readonly error?: string;
}

// ── ZIP reader (minimal central-directory walker) ──────────────────────

interface ZipEntry {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly compressionMethod: number; // 0=stored, 8=deflate
  readonly localHeaderOffset: number;
}

/** Find the End of Central Directory Record by scanning backwards. */
function findEOCD(buf: Buffer): number {
  // EOCD signature: 0x06054b50 (PK\x05\x06). Comment up to 65535 bytes.
  // Search the last 65557 bytes (22 header + max comment).
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      // Sanity: comment length at offset+20 should land us at the end.
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

/** Parse Central Directory entries from a ZIP buffer. */
function readCentralDirectory(buf: Buffer): ZipEntry[] {
  const eocdOff = findEOCD(buf);
  if (eocdOff < 0) throw new Error("invalid pptx: no End of Central Directory Record found");
  const cdEntries = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  if (cdOffset + cdSize > buf.length) {
    throw new Error("invalid pptx: central directory extends past EOF");
  }
  const out: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`invalid pptx: malformed central directory at entry ${i}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const uncompressed = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf-8", p + 46, p + 46 + nameLen);
    out.push({
      name,
      compressedSize: compressed,
      uncompressedSize: uncompressed,
      compressionMethod: method,
      localHeaderOffset: localOff,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Read the raw bytes for a single ZIP entry. */
function readEntryBytes(buf: Buffer, entry: ZipEntry): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`invalid pptx: malformed local header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataOff = off + 30 + nameLen + extraLen;
  if (dataOff + entry.compressedSize > buf.length) {
    throw new Error(`invalid pptx: entry ${entry.name} data extends past EOF`);
  }
  const compressed = buf.subarray(dataOff, dataOff + entry.compressedSize);
  if (entry.compressionMethod === 0) return compressed;
  if (entry.compressionMethod === 8) {
    try {
      return inflateRawSync(compressed);
    } catch (e) {
      throw new Error(
        `invalid pptx: failed to inflate ${entry.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  throw new Error(
    `invalid pptx: unsupported compression method ${entry.compressionMethod} for ${entry.name}`,
  );
}

// ── XML helpers ────────────────────────────────────────────────────────

/** Decode the five canonical XML entities + numeric character refs. */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

/**
 * Pull structural events from a slide / notes XML in document order:
 *   - text runs from <a:t>...</a:t>
 *   - picture markers from <p:pic>...</p:pic> blocks
 *   - paragraph boundaries from </a:p>
 *
 * Returns an ordered list so we can emit `![image]` markers in reading
 * order alongside the text runs they're adjacent to.
 */
interface StructuralEvent {
  readonly kind: "text" | "image" | "paragraph";
  readonly value: string;
}

function pullStructuralEvents(xml: string): StructuralEvent[] {
  const events: StructuralEvent[] = [];
  // Combined regex: matches <a:t>...</a:t>, <p:pic ...>...</p:pic>, or </a:p>.
  const re =
    /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<p:pic\b[^>]*>[\s\S]*?<\/p:pic>|<p:pic\b[^>]*\/>|<\/a:p>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const full = m[0];
    if (full.startsWith("<a:t")) {
      events.push({ kind: "text", value: decodeEntities(m[1] ?? "") });
    } else if (full.startsWith("<p:pic")) {
      events.push({ kind: "image", value: "" });
    } else {
      // </a:p>
      events.push({ kind: "paragraph", value: "" });
    }
  }
  return events;
}

/** Render structural events for a slide N into a markdown body fragment. */
function renderSlideBody(events: readonly StructuralEvent[], slideNumber: number): string {
  if (events.length === 0) return "";
  const lines: string[] = [];
  let currentLine = "";
  let imageCounter = 0;
  for (const ev of events) {
    if (ev.kind === "text") {
      currentLine += ev.value;
    } else if (ev.kind === "image") {
      imageCounter++;
      // Flush any current line first so image markers stand on their own line.
      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = "";
      }
      lines.push(`![image](slide_${slideNumber}_image_${imageCounter})`);
    } else if (ev.kind === "paragraph") {
      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = "";
      }
    }
  }
  if (currentLine.length > 0) lines.push(currentLine);
  // Collapse runs of blank lines, but keep at most one blank between blocks.
  const collapsed: string[] = [];
  let prevBlank = false;
  for (const l of lines) {
    const isBlank = l.trim().length === 0;
    if (isBlank && prevBlank) continue;
    collapsed.push(l);
    prevBlank = isBlank;
  }
  // Trim trailing blanks.
  while (collapsed.length > 0 && collapsed[collapsed.length - 1]!.trim().length === 0) {
    collapsed.pop();
  }
  return collapsed.join("\n");
}

/** Render notes (text-only — no image markers) for a slide. */
function renderNotesBody(events: readonly StructuralEvent[]): string {
  if (events.length === 0) return "";
  const lines: string[] = [];
  let currentLine = "";
  for (const ev of events) {
    if (ev.kind === "text") {
      currentLine += ev.value;
    } else if (ev.kind === "paragraph") {
      if (currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = "";
      }
    }
    // Skip image events in notes — speaker notes are text.
  }
  if (currentLine.length > 0) lines.push(currentLine);
  // Strip blanks.
  return lines.filter((l) => l.trim().length > 0).join("\n");
}

// ── Slide enumeration ──────────────────────────────────────────────────

/**
 * Find slide N from a filename like `ppt/slides/slide12.xml`. Returns
 * null if the name doesn't match the slide pattern. Slide files live
 * directly inside `ppt/slides/` (NOT in `_rels/`).
 */
function slideNumberFromName(name: string): number | null {
  const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
  return m && m[1] !== undefined ? Number.parseInt(m[1], 10) : null;
}

function notesNumberFromName(name: string): number | null {
  const m = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
  return m && m[1] !== undefined ? Number.parseInt(m[1], 10) : null;
}

function isMediaName(name: string): boolean {
  return name.startsWith("ppt/media/") && !name.endsWith("/");
}

// ── Public API ─────────────────────────────────────────────────────────

/**
 * Pull markdown text + slide/media/notes counts from a `.pptx` file.
 *
 * Per the contract in markitdown-bridge.ts, this returns a discriminated
 * union via `ok`: success has `markdown` + counts, failure has `error`.
 * No exceptions are thrown — every failure path is encoded in the result.
 */
export async function extractPptxToMarkdown(req: PptxExtractRequest): Promise<PptxExtractResult> {
  let buf: Buffer;
  try {
    buf = await readFile(req.pptxPath);
  } catch (e) {
    return {
      ok: false,
      error: `cannot read pptx file: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  // Magic-byte sniff: every ZIP starts with PK\x03\x04 (local header) or
  // PK\x05\x06 (empty zip = EOCD only). PPTX always has at least one file.
  if (
    buf.length < 4 ||
    buf[0] !== 0x50 ||
    buf[1] !== 0x4b ||
    (buf[2] !== 0x03 && buf[2] !== 0x05) ||
    (buf[3] !== 0x04 && buf[3] !== 0x06)
  ) {
    return { ok: false, error: "invalid pptx: file does not start with ZIP magic bytes" };
  }

  let entries: ZipEntry[];
  try {
    entries = readCentralDirectory(buf);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  // Index entries by name + collect slide/notes/media file lists.
  const slideEntries: Array<{ n: number; entry: ZipEntry }> = [];
  const notesEntries = new Map<number, ZipEntry>();
  let mediaCount = 0;

  for (const ent of entries) {
    const s = slideNumberFromName(ent.name);
    if (s !== null) {
      slideEntries.push({ n: s, entry: ent });
      continue;
    }
    const nn = notesNumberFromName(ent.name);
    if (nn !== null) {
      notesEntries.set(nn, ent);
      continue;
    }
    if (isMediaName(ent.name)) {
      mediaCount++;
    }
  }

  // Sort slides by slide number to preserve presentation order.
  slideEntries.sort((a, b) => a.n - b.n);

  const slideBlocks: string[] = [];
  let notesCount = 0;

  for (const { n, entry } of slideEntries) {
    let xml: string;
    try {
      const raw = readEntryBytes(buf, entry);
      xml = raw.toString("utf-8");
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const events = pullStructuralEvents(xml);
    const body = renderSlideBody(events, n);

    let notesBody = "";
    const noteEntry = notesEntries.get(n);
    if (noteEntry !== undefined) {
      try {
        const noteRaw = readEntryBytes(buf, noteEntry);
        const noteEvents = pullStructuralEvents(noteRaw.toString("utf-8"));
        notesBody = renderNotesBody(noteEvents);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      if (notesBody.length > 0) notesCount++;
    }

    const parts: string[] = [`## Slide ${n}`, ""];
    if (body.length > 0) {
      parts.push(body);
      parts.push("");
    }
    if (notesBody.length > 0) {
      parts.push("### Notes", "");
      parts.push(notesBody);
      parts.push("");
    }
    slideBlocks.push(
      parts
        .join("\n")
        .replace(/\n{3,}$/, "\n")
        .trimEnd(),
    );
  }

  const markdown = slideBlocks.join("\n\n").trim();

  return {
    ok: true,
    markdown,
    slideCount: slideEntries.length,
    mediaCount,
    notesCount,
  };
}

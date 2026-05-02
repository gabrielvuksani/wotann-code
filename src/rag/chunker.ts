/**
 * chunker — port of llama_index + haystack chunking strategies.
 *
 * Pure, immutable functions. Each strategy returns `Chunk` records with
 * absolute character offsets into the source text plus a `kind` tag and an
 * optional `parent` (for `hierarchical`). Caller decides what to do with
 * the chunks (embed, index, etc.).
 *
 * Strategies:
 *   - `fixed`        : sliding window by character count, with overlap
 *   - `sentence`     : split on terminal punctuation then re-pack to budget
 *   - `paragraph`    : split on blank lines then re-pack to budget
 *   - `semantic`     : split on heading-style markers (markdown-aware)
 *   - `hierarchical` : section -> paragraph (parent links wired)
 *
 * No external models. No embeddings. No child_process. Caller-supplied
 * size + overlap; deterministic output.
 *
 * Quality bars: stateless, immutable, <=300 LOC, deterministic.
 */

// ── Types ──────────────────────────────────────────────────────

export type ChunkKind = "fixed" | "sentence" | "paragraph" | "semantic" | "hierarchical";

export interface Chunk {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly kind: ChunkKind;
  /** Index into the same chunk array of the parent (hierarchical only). */
  readonly parent?: number;
}

export interface ChunkOptions {
  /** Target chunk size in characters. Default 512. */
  readonly size?: number;
  /** Overlap between adjacent chunks (characters). Default 64. Used by `fixed`. */
  readonly overlap?: number;
}

// ── Constants ──────────────────────────────────────────────────

const DEFAULT_SIZE = 512;
const DEFAULT_OVERLAP = 64;

// ── Strategy: fixed ────────────────────────────────────────────

export function chunkFixed(text: string, opts: ChunkOptions = {}): readonly Chunk[] {
  const size = Math.max(1, opts.size ?? DEFAULT_SIZE);
  const overlap = Math.min(Math.max(0, opts.overlap ?? DEFAULT_OVERLAP), size - 1);
  if (text.length === 0) return [];
  const out: Chunk[] = [];
  const step = size - overlap;
  for (let i = 0; i < text.length; i += step) {
    const end = Math.min(text.length, i + size);
    out.push({ text: text.slice(i, end), start: i, end, kind: "fixed" });
    if (end === text.length) break;
  }
  return out;
}

// ── Strategy: sentence ─────────────────────────────────────────

interface Span {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const SENTENCE_TERMINATORS = new Set([".", "!", "?"]);
const WHITESPACE = /\s/;

function splitSentences(text: string): readonly Span[] {
  const out: Span[] = [];
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (SENTENCE_TERMINATORS.has(ch)) {
      let j = i + 1;
      while (j < text.length && WHITESPACE.test(text[j] ?? "")) j++;
      const slice = text.slice(cursor, i + 1);
      if (slice.trim().length > 0) {
        out.push({ start: cursor, end: i + 1, text: slice });
      }
      cursor = j;
      i = j;
    } else {
      i++;
    }
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    if (tail.trim().length > 0) {
      out.push({ start: cursor, end: text.length, text: tail });
    }
  }
  return out;
}

function packSpans(spans: readonly Span[], size: number, kind: ChunkKind): readonly Chunk[] {
  if (spans.length === 0) return [];
  const out: Chunk[] = [];
  const first = spans[0];
  if (!first) return [];
  let bufStart = first.start;
  let bufEnd = bufStart;
  let bufText = "";
  for (const s of spans) {
    const wouldBe = bufText.length === 0 ? s.text.length : bufText.length + 1 + s.text.length;
    if (bufText.length > 0 && wouldBe > size) {
      out.push({ text: bufText, start: bufStart, end: bufEnd, kind });
      bufStart = s.start;
      bufEnd = s.end;
      bufText = s.text;
      continue;
    }
    if (bufText.length === 0) {
      bufStart = s.start;
      bufText = s.text;
    } else {
      bufText += " " + s.text;
    }
    bufEnd = s.end;
  }
  if (bufText.length > 0) {
    out.push({ text: bufText, start: bufStart, end: bufEnd, kind });
  }
  return out;
}

export function chunkSentence(text: string, opts: ChunkOptions = {}): readonly Chunk[] {
  const size = Math.max(1, opts.size ?? DEFAULT_SIZE);
  return packSpans(splitSentences(text), size, "sentence");
}

// ── Strategy: paragraph ────────────────────────────────────────

function splitParagraphs(text: string): readonly Span[] {
  const out: Span[] = [];
  if (text.length === 0) return out;
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    // Look for a blank line: \n followed by optional whitespace then \n.
    if (text[i] === "\n") {
      let j = i + 1;
      while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\r")) j++;
      if (j < text.length && text[j] === "\n") {
        const end = i;
        const slice = text.slice(cursor, end);
        if (slice.trim().length > 0) {
          out.push({ start: cursor, end, text: slice });
        }
        // Skip the blank line(s).
        let k = j + 1;
        while (
          k < text.length &&
          (text[k] === " " || text[k] === "\t" || text[k] === "\r" || text[k] === "\n")
        )
          k++;
        cursor = k;
        i = k;
        continue;
      }
    }
    i++;
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor);
    if (tail.trim().length > 0) {
      out.push({ start: cursor, end: text.length, text: tail });
    }
  }
  return out;
}

export function chunkParagraph(text: string, opts: ChunkOptions = {}): readonly Chunk[] {
  const size = Math.max(1, opts.size ?? DEFAULT_SIZE);
  return packSpans(splitParagraphs(text), size, "paragraph");
}

// ── Strategy: semantic (markdown headings) ─────────────────────

function isHeadingLine(line: string): boolean {
  let i = 0;
  let hashes = 0;
  while (i < line.length && line[i] === "#" && hashes < 7) {
    hashes++;
    i++;
  }
  if (hashes < 1 || hashes > 6) return false;
  if (i >= line.length || line[i] !== " ") return false;
  // require non-space after the space
  let j = i + 1;
  while (j < line.length && (line[j] === " " || line[j] === "\t")) j++;
  return j < line.length;
}

function splitHeadingSections(text: string): readonly Span[] {
  const lines = text.split(/\r?\n/);
  const out: Span[] = [];
  let cursor = 0;
  let sectionStart = 0;
  let sectionText = "";

  function flush(end: number): void {
    if (sectionText.trim().length > 0) {
      out.push({ start: sectionStart, end, text: sectionText });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const lineStart = cursor;
    if (isHeadingLine(line) && sectionText.length > 0) {
      flush(lineStart === 0 ? 0 : lineStart - 1);
      sectionStart = lineStart;
      sectionText = line;
    } else if (sectionText.length === 0) {
      sectionStart = lineStart;
      sectionText = line;
    } else {
      sectionText += "\n" + line;
    }
    cursor += line.length + 1;
  }
  flush(text.length);
  return out;
}

export function chunkSemantic(text: string, opts: ChunkOptions = {}): readonly Chunk[] {
  const size = Math.max(1, opts.size ?? DEFAULT_SIZE);
  const sections = splitHeadingSections(text);
  return packSpans(sections, size, "semantic");
}

// ── Strategy: hierarchical ─────────────────────────────────────

export function chunkHierarchical(text: string, opts: ChunkOptions = {}): readonly Chunk[] {
  const size = Math.max(1, opts.size ?? DEFAULT_SIZE);
  const sections = splitHeadingSections(text);
  const out: Chunk[] = [];
  for (const sec of sections) {
    const parentIdx = out.length;
    out.push({ text: sec.text, start: sec.start, end: sec.end, kind: "hierarchical" });
    const paras = splitParagraphs(sec.text);
    const packed = packSpans(paras, size, "hierarchical");
    for (const p of packed) {
      out.push({
        text: p.text,
        start: sec.start + p.start,
        end: sec.start + p.end,
        kind: "hierarchical",
        parent: parentIdx,
      });
    }
  }
  return out;
}

// ── Dispatch ───────────────────────────────────────────────────

export function chunk(text: string, kind: ChunkKind, opts: ChunkOptions = {}): readonly Chunk[] {
  switch (kind) {
    case "fixed":
      return chunkFixed(text, opts);
    case "sentence":
      return chunkSentence(text, opts);
    case "paragraph":
      return chunkParagraph(text, opts);
    case "semantic":
      return chunkSemantic(text, opts);
    case "hierarchical":
      return chunkHierarchical(text, opts);
    default: {
      const _exhaustive: never = kind;
      void _exhaustive;
      return [];
    }
  }
}

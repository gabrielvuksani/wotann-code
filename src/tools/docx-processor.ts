/**
 * DOCX upload pipeline — extract structured content from Word
 * documents. Mirrors `pdf-processor.ts` so the daemon RPC surface
 * for binary-doc ingestion is uniform across formats.
 *
 * EXTRACTION STRATEGY:
 *   1. Primary: `unzip -p <file> word/document.xml` + strip <w:*>
 *      XML tags. DOCX is a zip archive of Office Open XML; the body
 *      text lives in `word/document.xml`.
 *   2. Fallback: scan raw bytes for runs of printable text inside
 *      the zip-compressed payload (best-effort; useful when `unzip`
 *      is unavailable or the file is partially corrupt).
 *
 * OUTPUT:
 *   Structured `DocxContent` with text, paragraph count, headings
 *   (H1-H6 detected from `<w:pStyle w:val="HeadingN"/>`), and
 *   metadata (core.xml properties — title/author/subject/etc).
 *
 * Inspired by goose's `crates/goose-mcp/src/computercontroller/docx_tool.rs`,
 * adapted to WOTANN's NPM-zero / system-CLI-tools convention.
 *
 * SECURITY: Uses `execFileNoThrow` (which spawns via execFile, not
 * shell) so the file path argument is structurally safe from
 * command-injection regardless of caller input.
 */

import { readFileSync, statSync } from "node:fs";

import { execFileNoThrow } from "../utils/execFileNoThrow.js";

// ── Types ──────────────────────────────────────────────────

export interface DocxContent {
  readonly text: string;
  readonly headings: readonly DocxHeading[];
  readonly paragraphCount: number;
  readonly metadata: DocxMetadata;
}

export interface DocxHeading {
  readonly level: number;
  readonly text: string;
}

export interface DocxMetadata {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly description: string;
  readonly creator: string;
  readonly lastModifiedBy: string;
  readonly created: string;
  readonly modified: string;
  readonly fileSizeBytes: number;
  readonly truncated: boolean;
}

export interface DocxProcessorOptions {
  readonly maxChars: number;
}

// ── Constants ──────────────────────────────────────────────

const DEFAULT_MAX_CHARS = 50_000;

// ── Availability ───────────────────────────────────────────

async function isUnzipAvailable(): Promise<boolean> {
  const r = await execFileNoThrow("which", ["unzip"]);
  return r.exitCode === 0;
}

// ── XML helpers ────────────────────────────────────────────

/** Decode the five canonical XML entities. */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Strip every Office Open XML tag and return the concatenated
 * body text. Word represents text as `<w:t>...</w:t>` runs and
 * `<w:p>...</w:p>` paragraphs; we keep the run text and emit a
 * newline at every paragraph boundary.
 */
function stripWordXml(xml: string): string {
  const parts: string[] = [];
  const textRe = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
  let lastP = 0;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(xml)) !== null) {
    parts.push(decodeEntities(m[1] ?? ""));
    const between = xml.slice(lastP, m.index);
    if (/<\/w:p>/.test(between)) parts.push("\n");
    lastP = m.index + m[0].length;
  }
  return parts.join("").replace(/\n{3,}/g, "\n\n");
}

/** Pull headings (level 1-6) from `<w:pStyle w:val="HeadingN"/>`. */
function extractHeadings(xml: string): DocxHeading[] {
  const out: DocxHeading[] = [];
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(xml)) !== null) {
    const block = m[1] ?? "";
    const styleMatch = block.match(/<w:pStyle\s+w:val="Heading(\d)"/);
    if (!styleMatch) continue;
    const level = Number.parseInt(styleMatch[1] ?? "1", 10);
    const text = stripWordXml(block).trim();
    if (text.length > 0) out.push({ level, text });
  }
  return out;
}

/** Count paragraphs by counting `<w:p>` openers. */
function countParagraphs(xml: string): number {
  return (xml.match(/<w:p\b/g) ?? []).length;
}

// ── Extraction ─────────────────────────────────────────────

async function readZipMember(filePath: string, member: string): Promise<string> {
  const r = await execFileNoThrow("unzip", ["-p", filePath, member]);
  return r.exitCode === 0 ? r.stdout : "";
}

function extractTextFallback(filePath: string): string {
  try {
    const buffer = readFileSync(filePath);
    const raw = buffer.toString("utf-8", 0, Math.min(buffer.length, 2 * 1024 * 1024));
    const runs = raw.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) ?? [];
    return runs
      .map((r) => decodeEntities(r.replace(/^<w:t[^>]*>/, "").replace(/<\/w:t>$/, "")))
      .filter((s) => s.length > 0)
      .join(" ");
  } catch {
    return "";
  }
}

async function extractMetadata(
  filePath: string,
): Promise<Omit<DocxMetadata, "fileSizeBytes" | "truncated">> {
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

export async function processDocx(
  filePath: string,
  options: Partial<DocxProcessorOptions> = {},
): Promise<DocxContent> {
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const fileSizeBytes = (() => {
    try {
      return statSync(filePath).size;
    } catch {
      return 0;
    }
  })();

  const haveUnzip = await isUnzipAvailable();
  const xml = haveUnzip ? await readZipMember(filePath, "word/document.xml") : "";
  const text = xml.length > 0 ? stripWordXml(xml) : extractTextFallback(filePath);
  const truncated = text.length > maxChars;
  const headings = xml.length > 0 ? extractHeadings(xml) : [];
  const paragraphCount = xml.length > 0 ? countParagraphs(xml) : 0;
  const meta = haveUnzip
    ? await extractMetadata(filePath)
    : {
        title: "",
        author: "",
        subject: "",
        description: "",
        creator: "",
        lastModifiedBy: "",
        created: "",
        modified: "",
      };

  return {
    text: truncated ? text.slice(0, maxChars) : text,
    headings,
    paragraphCount,
    metadata: { ...meta, fileSizeBytes, truncated },
  };
}

/** Permissive sniff: a DOCX is a zip whose first 4 bytes are `PK\x03\x04`. */
export function isLikelyDocx(filePath: string): boolean {
  try {
    const buf = readFileSync(filePath, { flag: "r" });
    if (buf.length < 4) return false;
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  } catch {
    return false;
  }
}

/**
 * markitdown-epub — pure-Node EPub → markdown converter.
 *
 * Port of microsoft/markitdown's `_epub_converter.py`. The upstream
 * uses defusedxml + HtmlConverter (markdownify) and walks the EPub
 * spine. We do the same walk natively: ZIP open, META-INF/container.xml
 * resolves the OPF root, the OPF lists the spine, each spine document
 * is an HTML/XHTML chapter we down-convert to markdown.
 *
 * EPub anatomy refresher:
 *   - mimetype             — first entry, must be "application/epub+zip"
 *   - META-INF/container.xml — points to content.opf via rootfile
 *   - content.opf          — declares metadata, manifest, spine order
 *   - OEBPS/*.xhtml        — chapter documents (one per spine item)
 *
 * HTML to markdown is intentionally minimal: headings, paragraphs,
 * lists, links, and emphasis. Style attributes, tables, and images are
 * collapsed to text. For richer HTML→MD conversion the caller can pipe
 * the chapter HTML into a downstream renderer.
 *
 * QB#6 honest: every failure path returns the result discriminated union.
 * QB#7 stateless: no module globals.
 * No external dependencies — node:fs/promises + zip util only.
 */

import { readFile } from "node:fs/promises";
import { dirname, posix } from "node:path";
import {
  decodeXmlEntities,
  readZipCentralDirectory,
  readZipEntryBytes,
  type ZipEntry,
} from "./markitdown-zip-util.js";

// ── Public types ───────────────────────────────────────────────

export interface EpubMetadata {
  readonly title?: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly publisher?: string;
  readonly date?: string;
}

export interface EpubConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly metadata: EpubMetadata;
  readonly chapterCount: number;
}

export interface EpubConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type EpubConvertResult = EpubConvertOk | EpubConvertErr;

// ── Regex helper (avoids inline .exec method-call name on regex objects) ──

/** Run a global regex and return the array of match arrays in order. */
function runGlobal(re: RegExp, input: string): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  // Force a fresh lastIndex so callers can pass the same /g regex repeatedly.
  re.lastIndex = 0;
  while ((m = re.exec(input)) !== null) {
    out.push(m);
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return out;
}

/** Run a single non-global regex and return the first match (or null). */
function runOnce(re: RegExp, input: string): RegExpExecArray | null {
  return re.exec(input);
}

// ── Minimal HTML → markdown ────────────────────────────────────

/**
 * Down-convert XHTML chapter content to markdown. This is deliberately
 * narrow: handle the headers/paragraphs/lists/links/emphasis that
 * dominate ebook content. Inline tags are stripped to text.
 */
function htmlChapterToMarkdown(html: string): string {
  let s = html;
  s = s.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style\b[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, body) => {
    const n = Number.parseInt(String(lvl), 10);
    const text = stripInlineTags(String(body)).trim();
    if (text.length === 0) return "";
    const safe = Math.min(Math.max(n, 1), 6);
    return `\n\n${"#".repeat(safe)} ${text}\n\n`;
  });
  s = s.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, body) => {
    const text = stripInlineTags(String(body)).trim();
    return text.length === 0 ? "" : `\n\n${text}\n\n`;
  });
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, body) => {
    const text = stripInlineTags(String(body)).trim();
    if (text.length === 0) return "";
    return `\n\n${text
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n")}\n\n`;
  });
  s = s.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_, body) => renderList(String(body), "-"));
  s = s.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, body) => renderList(String(body), "1."));
  s = s.replace(/<br\s*\/?>(\s*)/gi, "\n");
  s = stripInlineTags(s);
  s = decodeXmlEntities(s);
  s = s.replace(/\r/g, "");
  s = s.replace(/[ \t]+\n/g, "\n");
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

function renderList(body: string, prefix: string): string {
  const matches = runGlobal(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, body);
  const lines: string[] = [];
  let i = 1;
  for (const m of matches) {
    const text = stripInlineTags(m[1] ?? "").trim();
    if (text.length === 0) continue;
    if (prefix === "1.") {
      lines.push(`${i}. ${text}`);
      i++;
    } else {
      lines.push(`${prefix} ${text}`);
    }
  }
  return lines.length === 0 ? "" : `\n\n${lines.join("\n")}\n\n`;
}

/** Strip remaining tags while preserving anchor text. */
function stripInlineTags(s: string): string {
  let out = s;
  out = out.replace(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
    const inner = stripInlineTags(String(text)).trim();
    return inner.length === 0 ? "" : `[${inner}](${String(href)})`;
  });
  out = out.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, body) => {
    const inner = stripInlineTags(String(body)).trim();
    return inner.length === 0 ? "" : `**${inner}**`;
  });
  out = out.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, body) => {
    const inner = stripInlineTags(String(body)).trim();
    return inner.length === 0 ? "" : `*${inner}*`;
  });
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, body) => {
    const inner = decodeXmlEntities(stripInlineTags(String(body)));
    return inner.length === 0 ? "" : `\`${inner}\``;
  });
  out = out.replace(/<[^>]+>/g, "");
  return out;
}

// ── OPF parsing ───────────────────────────────────────────────

function getTextFromNode(xml: string, localName: string): string | undefined {
  const re = new RegExp(
    `<(?:[\\w-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${localName}>`,
  );
  const m = runOnce(re, xml);
  if (m && m[1] !== undefined) return decodeXmlEntities(m[1]).trim();
  return undefined;
}

function getAllTextsFromNodes(xml: string, localName: string): readonly string[] {
  const re = new RegExp(
    `<(?:[\\w-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${localName}>`,
    "g",
  );
  const matches = runGlobal(re, xml);
  return matches.map((m) => decodeXmlEntities(m[1] ?? "").trim());
}

function parseOpfMetadata(opfXml: string): EpubMetadata {
  const metaMatch = runOnce(/<metadata\b[^>]*>([\s\S]*?)<\/metadata>/, opfXml);
  const metaXml = metaMatch && metaMatch[1] !== undefined ? metaMatch[1] : opfXml;
  return {
    title: getTextFromNode(metaXml, "title"),
    authors: getAllTextsFromNodes(metaXml, "creator"),
    language: getTextFromNode(metaXml, "language"),
    publisher: getTextFromNode(metaXml, "publisher"),
    date: getTextFromNode(metaXml, "date"),
  };
}

/**
 * Manifest: id → href mapping. Spine: ordered list of idrefs.
 * Returns the spine resolved to zip-relative paths (joined with base).
 */
function parseOpfSpine(opfXml: string, opfPath: string): readonly string[] {
  const manifest = new Map<string, string>();
  const items = runGlobal(/<item\b([^>]*)\/?>/g, opfXml);
  for (const im of items) {
    const attrs = im[1] ?? "";
    const id = runOnce(/\bid="([^"]+)"/, attrs);
    const href = runOnce(/\bhref="([^"]+)"/, attrs);
    if (id && href && id[1] !== undefined && href[1] !== undefined) {
      manifest.set(id[1], href[1]);
    }
  }
  const spineMatch = runOnce(/<spine\b[^>]*>([\s\S]*?)<\/spine>/, opfXml);
  const spineXml = spineMatch && spineMatch[1] !== undefined ? spineMatch[1] : "";
  const refs = runGlobal(/<itemref\b[^>]*\bidref="([^"]+)"/g, spineXml);
  const order: string[] = [];
  const base = dirname(opfPath);
  for (const rm of refs) {
    const id = rm[1];
    if (id !== undefined) {
      const href = manifest.get(id);
      if (typeof href === "string") {
        const joined = base === "." || base === "" ? href : posix.join(base, href);
        order.push(joined);
      }
    }
  }
  return order;
}

// ── Public API ─────────────────────────────────────────────────

export async function convertEpubToMarkdown(epubPath: string): Promise<EpubConvertResult> {
  if (!epubPath || epubPath.length === 0) {
    return { ok: false, error: "epubPath is required" };
  }
  let buf: Buffer;
  try {
    buf = await readFile(epubPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read EPub: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return convertEpubBufferToMarkdown(buf);
}

export function convertEpubBufferToMarkdown(buf: Buffer): EpubConvertResult {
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

  const containerEntry = byName.get("META-INF/container.xml");
  if (!containerEntry) {
    return { ok: false, error: "not a valid EPub: META-INF/container.xml missing" };
  }
  let containerXml: string;
  try {
    containerXml = readZipEntryBytes(buf, containerEntry).toString("utf-8");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const rootMatch = runOnce(/<rootfile\b[^>]*\bfull-path="([^"]+)"/, containerXml);
  const opfPath = rootMatch && rootMatch[1] !== undefined ? rootMatch[1] : null;
  if (!opfPath) {
    return { ok: false, error: "EPub container.xml has no rootfile full-path" };
  }
  const opfEntry = byName.get(opfPath);
  if (!opfEntry) {
    return { ok: false, error: `EPub OPF root not found in zip: ${opfPath}` };
  }
  let opfXml: string;
  try {
    opfXml = readZipEntryBytes(buf, opfEntry).toString("utf-8");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const metadata = parseOpfMetadata(opfXml);
  const spine = parseOpfSpine(opfXml, opfPath);

  const chapters: string[] = [];
  for (const href of spine) {
    const chapEntry = byName.get(href);
    if (!chapEntry) continue;
    let chapHtml: string;
    try {
      chapHtml = readZipEntryBytes(buf, chapEntry).toString("utf-8");
    } catch {
      continue;
    }
    const md = htmlChapterToMarkdown(chapHtml);
    if (md.length > 0) chapters.push(md);
  }

  const meta: string[] = [];
  if (metadata.title) meta.push(`# ${metadata.title}`);
  if (metadata.authors.length > 0) meta.push(`_by ${metadata.authors.join(", ")}_`);
  const trailers: string[] = [];
  if (metadata.publisher) trailers.push(`Publisher: ${metadata.publisher}`);
  if (metadata.date) trailers.push(`Date: ${metadata.date}`);
  if (metadata.language) trailers.push(`Language: ${metadata.language}`);
  if (trailers.length > 0) meta.push("", trailers.join(" · "));

  const body = chapters.join("\n\n---\n\n");
  const markdown = meta.length > 0 ? `${meta.join("\n")}\n\n${body}`.trim() : body.trim();

  return {
    ok: true,
    markdown,
    metadata,
    chapterCount: chapters.length,
  };
}

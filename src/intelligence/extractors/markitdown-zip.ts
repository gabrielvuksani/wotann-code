/**
 * markitdown-zip — ZIP archive → markdown converter.
 *
 * Port of microsoft/markitdown's `_zip_converter.py`. Iterates entries
 * in the archive, dispatches each by extension to the appropriate
 * converter, and concatenates the results with a `## File:` heading.
 *
 * Recursion: nested ZIPs ARE traversed (with a depth cap to defend
 * against zip bombs). Each entry that doesn't have a converter is
 * listed as "(unsupported)" rather than silently dropped.
 *
 * QB#6 honest: every failure path returns a typed error; partial
 * successes still report which entries failed.
 * QB#7 stateless: no module globals.
 * QB#1 immutable: result is `readonly` from end to end.
 * No external dependencies — node:fs/promises + zip util only.
 */

import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { convertDocxBufferToMarkdown } from "./markitdown-docx.js";
import { convertEpubBufferToMarkdown } from "./markitdown-epub.js";
import { convertXlsxBufferToMarkdown } from "./markitdown-xlsx.js";
import {
  decodeXmlEntities,
  readZipCentralDirectory,
  readZipEntryBytes,
  type ZipEntry,
} from "./markitdown-zip-util.js";

// ── Public types ───────────────────────────────────────────────

export interface ZipEntrySummary {
  readonly name: string;
  readonly bytes: number;
  readonly converter: string;
  readonly ok: boolean;
  readonly error?: string;
}

export interface ZipConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly entries: readonly ZipEntrySummary[];
}

export interface ZipConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type ZipConvertResult = ZipConvertOk | ZipConvertErr;

export interface ZipConvertOptions {
  /** Max recursion depth for nested ZIPs. Default 2. */
  readonly maxDepth?: number;
  /** Skip entries whose decompressed size exceeds this many bytes. Default 10 MB. */
  readonly maxEntryBytes?: number;
}

// ── Text-decode helpers ────────────────────────────────────────

function looksLikeText(name: string): boolean {
  const ext = extname(name).toLowerCase();
  return [
    ".txt",
    ".md",
    ".markdown",
    ".csv",
    ".tsv",
    ".json",
    ".log",
    ".rst",
    ".html",
    ".htm",
    ".xml",
    ".yaml",
    ".yml",
    ".js",
    ".ts",
    ".py",
    ".go",
    ".rs",
    ".java",
    ".c",
    ".h",
    ".cpp",
  ].includes(ext);
}

function htmlToText(html: string): string {
  return decodeXmlEntities(html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")).trim();
}

// ── Entry dispatcher ──────────────────────────────────────────

interface DispatchResult {
  readonly markdown: string;
  readonly converter: string;
  readonly ok: boolean;
  readonly error?: string;
}

function dispatchEntry(
  name: string,
  bytes: Buffer,
  depth: number,
  maxDepth: number,
): DispatchResult {
  const ext = extname(name).toLowerCase();
  if (ext === ".docx") {
    const r = convertDocxBufferToMarkdown(bytes);
    return r.ok
      ? { markdown: r.markdown, converter: "docx", ok: true }
      : { markdown: "", converter: "docx", ok: false, error: r.error };
  }
  if (ext === ".xlsx") {
    const r = convertXlsxBufferToMarkdown(bytes);
    return r.ok
      ? { markdown: r.markdown, converter: "xlsx", ok: true }
      : { markdown: "", converter: "xlsx", ok: false, error: r.error };
  }
  if (ext === ".epub") {
    const r = convertEpubBufferToMarkdown(bytes);
    return r.ok
      ? { markdown: r.markdown, converter: "epub", ok: true }
      : { markdown: "", converter: "epub", ok: false, error: r.error };
  }
  if (ext === ".zip") {
    if (depth >= maxDepth) {
      return {
        markdown: "",
        converter: "zip",
        ok: false,
        error: `nested zip exceeds max depth ${maxDepth}`,
      };
    }
    const r = convertZipBufferToMarkdown(bytes, { maxDepth: maxDepth - depth - 1 });
    return r.ok
      ? { markdown: r.markdown, converter: "zip", ok: true }
      : { markdown: "", converter: "zip", ok: false, error: r.error };
  }
  if (ext === ".html" || ext === ".htm") {
    return {
      markdown: htmlToText(bytes.toString("utf-8")),
      converter: "html-text",
      ok: true,
    };
  }
  if (looksLikeText(name)) {
    return { markdown: bytes.toString("utf-8"), converter: "text", ok: true };
  }
  return {
    markdown: "",
    converter: "unsupported",
    ok: false,
    error: `no converter for extension ${ext || "(none)"}`,
  };
}

// ── Public API ─────────────────────────────────────────────────

export async function convertZipToMarkdown(
  zipPath: string,
  options: ZipConvertOptions = {},
): Promise<ZipConvertResult> {
  if (!zipPath || zipPath.length === 0) {
    return { ok: false, error: "zipPath is required" };
  }
  let buf: Buffer;
  try {
    buf = await readFile(zipPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read ZIP: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return convertZipBufferToMarkdown(buf, options);
}

export function convertZipBufferToMarkdown(
  buf: Buffer,
  options: ZipConvertOptions = {},
): ZipConvertResult {
  const maxDepth = options.maxDepth ?? 2;
  const maxEntryBytes = options.maxEntryBytes ?? 10 * 1024 * 1024;

  let cd: readonly ZipEntry[];
  try {
    cd = readZipCentralDirectory(buf);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const sections: string[] = [];
  const summaries: ZipEntrySummary[] = [];

  for (const entry of cd) {
    if (entry.name.endsWith("/")) continue; // directory marker
    if (entry.uncompressedSize > maxEntryBytes) {
      summaries.push({
        name: entry.name,
        bytes: entry.uncompressedSize,
        converter: "skipped",
        ok: false,
        error: `entry exceeds maxEntryBytes (${maxEntryBytes})`,
      });
      sections.push(
        `## File: ${entry.name}\n\n_(skipped: entry exceeds maxEntryBytes ${maxEntryBytes})_`,
      );
      continue;
    }
    let entryBuf: Buffer;
    try {
      entryBuf = readZipEntryBytes(buf, entry);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      summaries.push({
        name: entry.name,
        bytes: entry.uncompressedSize,
        converter: "decompress",
        ok: false,
        error: errMsg,
      });
      sections.push(`## File: ${entry.name}\n\n_(decompress failed: ${errMsg})_`);
      continue;
    }
    const dispatched = dispatchEntry(entry.name, entryBuf, 0, maxDepth);
    summaries.push({
      name: entry.name,
      bytes: entry.uncompressedSize,
      converter: dispatched.converter,
      ok: dispatched.ok,
      ...(dispatched.error ? { error: dispatched.error } : {}),
    });
    if (dispatched.ok && dispatched.markdown.length > 0) {
      sections.push(`## File: ${entry.name}\n\n${dispatched.markdown}`);
    } else if (!dispatched.ok) {
      sections.push(
        `## File: ${entry.name}\n\n_(${dispatched.converter}: ${dispatched.error ?? "failed"})_`,
      );
    } else {
      sections.push(`## File: ${entry.name}\n\n_(empty)_`);
    }
  }

  return {
    ok: true,
    markdown: sections.join("\n\n"),
    entries: summaries,
  };
}

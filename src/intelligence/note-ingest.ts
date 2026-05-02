/**
 * note-ingest — port of khoj-ai/khoj's notes ingest.
 *
 * khoj walks Obsidian/Notion vaults and surfaces them to chat. The
 * heaviest lift in khoj's pipeline is the *parser*: it understands
 * YAML frontmatter, wiki-links, and front-matter tags. Indexing is a
 * separate concern — once you have parsed records you can drop them
 * into any retriever.
 *
 * This module ports ONLY the parser/walker. No indexing, no embeddings,
 * no DB. Output is a stream of `NoteRecord` objects that downstream
 * code (memory store, RAG pipeline, claude-mem) can consume.
 *
 * Design (single file, ≤300 LOC):
 *   - Walks a directory recursively for `.md`, `.txt`, `.org`.
 *   - Parses YAML frontmatter delimited by `---` (or `+++`).
 *   - Extracts `[[wikilinks]]` and standard markdown `[text](url)` links.
 *   - Skips hidden files and the `.obsidian` directory by default.
 *   - Stateless and pure — every call is independent.
 *
 * Quality bars:
 *   - Bar #6 honest stubs: yamlError surfaced; no silent empty.
 *   - Bar #7 stateless: no module globals.
 *   - Bar #11: reuses `yaml` (already in package.json) for frontmatter.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { parse as parseYaml } from "yaml";

// ── Public types ───────────────────────────────────────────────

export interface NoteFrontmatter {
  /** Parsed YAML frontmatter — `Record<string, unknown>` after parse. */
  readonly raw: Readonly<Record<string, unknown>>;
  /** Tags pulled from `tags:` (string or string[]) — normalized to []. */
  readonly tags: readonly string[];
  /** Any YAML parse error message. Empty string when OK. */
  readonly yamlError: string;
}

export interface NoteLink {
  readonly kind: "wiki" | "markdown";
  readonly target: string;
  /** Display text for `[[target|alias]]` or `[alias](target)`. */
  readonly alias?: string;
}

export interface NoteRecord {
  readonly path: string;
  /** Path relative to the walk root — useful for stable IDs. */
  readonly relativePath: string;
  readonly frontmatter: NoteFrontmatter;
  readonly body: string;
  readonly links: readonly NoteLink[];
  readonly bytes: number;
  readonly modifiedMs: number;
}

export interface NoteIngestOptions {
  /** Extensions to include (default: .md/.txt/.org). */
  readonly extensions?: readonly string[];
  /** Hard cap on files emitted (default 5000). */
  readonly maxFiles?: number;
  /** Hard cap on body bytes per file (default 1 MiB). */
  readonly maxBytes?: number;
  /** Skip directories whose name matches any entry (default common). */
  readonly skipDirs?: readonly string[];
}

export interface IngestOk {
  readonly ok: true;
  readonly records: readonly NoteRecord[];
  readonly skipped: number;
}
export interface IngestErr {
  readonly ok: false;
  readonly error: string;
  readonly hint?: string;
}
export type IngestResult = IngestOk | IngestErr;

// ── Defaults ───────────────────────────────────────────────────

const DEFAULT_EXTENSIONS: readonly string[] = [".md", ".markdown", ".txt", ".org"];
const DEFAULT_SKIP_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  ".obsidian",
  ".trash",
  "dist",
];
const DEFAULT_MAX_FILES = 5000;
const DEFAULT_MAX_BYTES = 1024 * 1024;

// ── Frontmatter ────────────────────────────────────────────────

const FRONTMATTER_DELIMITER = /^(---|\+\+\+)\s*$/;

interface SplitFrontmatter {
  readonly frontmatter: NoteFrontmatter;
  readonly body: string;
}

function splitFrontmatter(content: string): SplitFrontmatter {
  const lines = content.split(/\r?\n/);
  if (lines.length < 2 || !FRONTMATTER_DELIMITER.test(lines[0] ?? "")) {
    return {
      frontmatter: { raw: {}, tags: [], yamlError: "" },
      body: content,
    };
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (FRONTMATTER_DELIMITER.test(lines[i] ?? "")) {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    // No closing delimiter → treat whole file as body.
    return {
      frontmatter: { raw: {}, tags: [], yamlError: "no closing frontmatter delimiter" },
      body: content,
    };
  }
  const yamlText = lines.slice(1, endIdx).join("\n");
  let raw: Record<string, unknown> = {};
  let yamlError = "";
  try {
    const parsed: unknown = parseYaml(yamlText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch (err) {
    yamlError = err instanceof Error ? err.message : String(err);
  }
  const tags = normalizeTags(raw["tags"]);
  const body = lines.slice(endIdx + 1).join("\n");
  return { frontmatter: { raw, tags, yamlError }, body };
}

function normalizeTags(value: unknown): readonly string[] {
  if (typeof value === "string") {
    return value
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .map((s) => s.trim());
  }
  return [];
}

// ── Link extraction ────────────────────────────────────────────

const WIKI_LINK = /\[\[([^\]\n]+)\]\]/g;
const MD_LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

function extractLinks(body: string): readonly NoteLink[] {
  const links: NoteLink[] = [];
  for (const match of body.matchAll(WIKI_LINK)) {
    const inner = match[1] ?? "";
    const [target, alias] = inner.split("|").map((s) => s.trim());
    links.push({
      kind: "wiki",
      target: target ?? "",
      ...(alias && alias.length > 0 ? { alias } : {}),
    });
  }
  for (const match of body.matchAll(MD_LINK)) {
    const alias = match[1] ?? "";
    const target = match[2] ?? "";
    links.push({ kind: "markdown", target, alias });
  }
  return links;
}

// ── Walker ─────────────────────────────────────────────────────

async function walkDir(
  root: string,
  current: string,
  exts: ReadonlySet<string>,
  skipDirs: ReadonlySet<string>,
  out: string[],
  maxFiles: number,
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(current);
  } catch {
    return; // unreadable dir — skip silently
  }
  for (const name of entries) {
    if (out.length >= maxFiles) return;
    if (name.startsWith(".") && !skipDirs.has(name)) {
      // Hidden files like `.foo.md` are not parsed — Obsidian convention.
      continue;
    }
    const full = join(current, name);
    let s;
    try {
      s = await stat(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) {
      if (skipDirs.has(name)) continue;
      await walkDir(root, full, exts, skipDirs, out, maxFiles);
    } else if (s.isFile()) {
      const lower = name.toLowerCase();
      const dot = lower.lastIndexOf(".");
      const ext = dot === -1 ? "" : lower.slice(dot);
      if (exts.has(ext)) out.push(full);
    }
  }
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Walk a directory and parse note files. Stateless: every invocation
 * re-reads the directory. Returns a typed `IngestResult`.
 */
export async function ingestNotes(
  rootDir: string,
  options: NoteIngestOptions = {},
): Promise<IngestResult> {
  if (!rootDir || rootDir.length === 0) {
    return { ok: false, error: "rootDir is required" };
  }
  let rootStat;
  try {
    rootStat = await stat(rootDir);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      hint: "rootDir does not exist or is not readable.",
    };
  }
  if (!rootStat.isDirectory()) {
    return { ok: false, error: `rootDir is not a directory: ${rootDir}` };
  }

  const exts = new Set((options.extensions ?? DEFAULT_EXTENSIONS).map((e) => e.toLowerCase()));
  const skipDirs = new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS);
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  const filePaths: string[] = [];
  await walkDir(rootDir, rootDir, exts, skipDirs, filePaths, maxFiles);

  const records: NoteRecord[] = [];
  let skipped = 0;
  for (const path of filePaths) {
    let content: string;
    let bytes: number;
    let modifiedMs: number;
    try {
      const buf = await readFile(path);
      bytes = buf.byteLength;
      if (bytes > maxBytes) {
        skipped += 1;
        continue;
      }
      content = buf.toString("utf-8");
      const s = await stat(path);
      modifiedMs = s.mtimeMs;
    } catch {
      skipped += 1;
      continue;
    }
    const { frontmatter, body } = splitFrontmatter(content);
    const links = extractLinks(body);
    records.push({
      path,
      relativePath: relative(rootDir, path),
      frontmatter,
      body,
      links,
      bytes,
      modifiedMs,
    });
  }
  return { ok: true, records, skipped };
}

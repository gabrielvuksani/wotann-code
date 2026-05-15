/**
 * blast-radius — port of contextplus's `get_blast_radius` tool.
 *
 * Goal: For a given symbol (function/class/variable name), return every
 * cross-file usage site, plus a "LOW USAGE" warning when usage is
 * suspiciously low (≤1 hit — likely dead code or unused export).
 *
 * Strategy (preferred order):
 *   1. tree-sitter via `src/intelligence/code-graph.ts`. We re-use the
 *      auto-detect parser registry to walk identifier nodes whose text
 *      matches the requested symbol. Tree-sitter gives whole-word
 *      identity matching without regex pitfalls.
 *   2. ripgrep (`rg`) if available — fast word-boundary text search.
 *   3. Pure Node regex fallback — walks files and matches `\bsymbol\b`.
 *
 * All subprocess calls go through `src/utils/execFileNoThrow.ts`, which
 * uses execFile (argv-based) — no shell, no injection surface.
 *
 * Honest failure modes (never throws):
 *   - missing `rootDir` → empty `usages`, `warning: "engine unavailable: ..."`
 *   - all engines fail (rare, e.g. unreadable dir) → same shape
 *   - empty repo → `warning` carries the "LOW USAGE: ≤1 usage" hint
 *
 * Skipped directories by default: node_modules, .git, dist, dist-cjs,
 * build, coverage. These are the canonical noise generators for symbol
 * searches in a TS monorepo and align with the existing code-graph
 * walker (extended with `dist-cjs` and `coverage` because WOTANN ships
 * a CJS mirror and a vitest coverage tree).
 *
 * No new dependencies. No throws. Read-only.
 *
 * Quality bars honored:
 *   - QB#7 stateless (no module-global mutation after init).
 *   - QB#6 honest "engine unavailable" stub instead of silent zero.
 *   - QB#13 strict equality + NODE_ENV-free behavior (deterministic
 *     production path even under test).
 *   - QB#19 zombie-instance check: every entry point in this module is
 *     called from the public function — no dead-code branches.
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";

import {
  buildWithTreeSitter,
  type TreeSitterShim,
  type TreeSitterNode,
  type CodeGraph,
} from "./code-graph.js";
import { execFileNoThrow } from "../utils/execFileNoThrow.js";

// ── Public types ───────────────────────────────────────────────

export type Language = "typescript" | "javascript" | "python" | "rust" | "go" | "swift";

export interface BlastRadiusOptions {
  readonly symbol: string;
  readonly rootDir: string;
  readonly languages?: readonly Language[];
  readonly maxUsages?: number;
}

export interface UsageSite {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly preview: string;
}

export interface BlastRadiusResult {
  readonly symbol: string;
  readonly usages: readonly UsageSite[];
  readonly truncated: boolean;
  readonly warning: string | null;
}

// ── Constants ─────────────────────────────────────────────────

const DEFAULT_MAX_USAGES = 200;

const DEFAULT_SKIP_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "dist-cjs",
  "build",
  "coverage",
];

/**
 * Map a `Language` to the extensions we'll search. Kept as a single
 * source of truth so callers can pass `languages: ["typescript"]` and
 * get just `.ts`/`.tsx`.
 */
const LANG_EXTENSIONS: Readonly<Record<Language, readonly string[]>> = {
  typescript: [".ts", ".tsx"],
  javascript: [".js", ".jsx", ".mjs", ".cjs"],
  python: [".py"],
  rust: [".rs"],
  go: [".go"],
  swift: [".swift"],
};

const ALL_DEFAULT_EXTS: readonly string[] = Object.values(LANG_EXTENSIONS).flat();

// ── Public API ────────────────────────────────────────────────

export async function getBlastRadius(opts: BlastRadiusOptions): Promise<BlastRadiusResult> {
  const symbol = opts.symbol;
  const rootDir = opts.rootDir;
  const maxUsages = opts.maxUsages ?? DEFAULT_MAX_USAGES;
  const exts = extensionsFor(opts.languages);

  // Symbol guard — empty / whitespace-only symbols are nonsensical here
  // and would produce wildcard noise.
  if (symbol.trim().length === 0) {
    return Object.freeze({
      symbol,
      usages: Object.freeze([] as readonly UsageSite[]),
      truncated: false,
      warning: "engine unavailable: empty symbol",
    });
  }

  // Validate rootDir up front — every backend would otherwise fail
  // silently, masking the real problem.
  if (!existsSync(rootDir)) {
    return Object.freeze({
      symbol,
      usages: Object.freeze([] as readonly UsageSite[]),
      truncated: false,
      warning: `engine unavailable: rootDir does not exist: ${rootDir}`,
    });
  }

  // 1. Tree-sitter path. Only meaningful for JS/TS — Python/Rust/Go/Swift
  //    grammars are not bundled by code-graph. For any non-JS/TS request
  //    we skip directly to ripgrep/grep.
  const tsApplicable = exts.some((e) => e === ".ts" || e === ".tsx" || e === ".js" || e === ".jsx");
  if (tsApplicable) {
    const tsResult = await tryTreeSitter(symbol, rootDir, exts, maxUsages);
    if (tsResult !== null) return finalize(symbol, tsResult.usages, tsResult.truncated, maxUsages);
  }

  // 2. ripgrep path. We probe `which rg` rather than try-execute so we
  //    can report a clean "engine unavailable" string when both paths
  //    fail downstream.
  const rgAvailable = await hasRipgrep();
  if (rgAvailable) {
    const rgResult = await tryRipgrep(symbol, rootDir, exts, maxUsages);
    if (rgResult !== null) return finalize(symbol, rgResult.usages, rgResult.truncated, maxUsages);
  }

  // 3. Pure Node fallback.
  const grepResult = await tryNodeGrep(symbol, rootDir, exts, maxUsages);
  if (grepResult !== null)
    return finalize(symbol, grepResult.usages, grepResult.truncated, maxUsages);

  // 4. Every engine failed — emit honest stub.
  return Object.freeze({
    symbol,
    usages: Object.freeze([] as readonly UsageSite[]),
    truncated: false,
    warning: "engine unavailable: tree-sitter, ripgrep, and node-grep all failed",
  });
}

// ── Engine adapters ───────────────────────────────────────────

interface RawHits {
  readonly usages: readonly UsageSite[];
  readonly truncated: boolean;
}

/**
 * Tree-sitter adapter. Returns null when the parser registry can't be
 * loaded (no tree-sitter installed, or no .ts/.tsx/.js/.jsx grammar
 * was registered). Returns RawHits otherwise.
 *
 * We re-use buildWithTreeSitter's auto-detect path, then re-walk the
 * source files ourselves to collect IDENTIFIER nodes by text. The
 * code-graph walker emits only declarations; for blast-radius we need
 * every reference.
 */
async function tryTreeSitter(
  symbol: string,
  rootDir: string,
  exts: readonly string[],
  maxUsages: number,
): Promise<RawHits | null> {
  // Probe whether tree-sitter is installed by calling buildWithTreeSitter
  // and checking the failure mode. If it's "not-installed", bail to
  // ripgrep. Anything else (success or per-file parse errors) is fine.
  const probe = await buildWithTreeSitter(rootDir);
  if (!probe.ok && probe.error === "tree-sitter-not-installed") return null;
  if (!probe.ok) return null; // Other tree-sitter errors → fall back
  return await collectViaTreeSitter(symbol, rootDir, exts, maxUsages, probe.graph);
}

/**
 * Walk the file list embedded in a successful tree-sitter graph,
 * re-parse each file via a shim borrowed from the cache, and emit
 * UsageSite entries for every identifier node whose text matches the
 * symbol.
 */
async function collectViaTreeSitter(
  symbol: string,
  rootDir: string,
  exts: readonly string[],
  maxUsages: number,
  graph: CodeGraph,
): Promise<RawHits | null> {
  // Distinct files from the graph (modules are emitted once per file).
  const seen = new Set<string>();
  const files: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "module") continue;
    if (seen.has(node.path)) continue;
    seen.add(node.path);
    if (!exts.includes(extname(node.path).toLowerCase())) continue;
    files.push(node.path);
  }
  if (files.length === 0) return { usages: Object.freeze([]), truncated: false };

  let shim: {
    javascript: TreeSitterShim | null;
    typescript: TreeSitterShim | null;
    tsx: TreeSitterShim | null;
  };
  try {
    shim = await loadShimsInline();
  } catch {
    return null;
  }
  if (shim.javascript === null && shim.typescript === null && shim.tsx === null) {
    return null;
  }

  const hits: UsageSite[] = [];
  let truncated = false;
  for (const rel of files) {
    if (hits.length >= maxUsages) {
      truncated = true;
      break;
    }
    const ext = extname(rel).toLowerCase();
    const chosen = pickShim(ext, shim);
    if (chosen === null) continue;
    const abs = join(rootDir, rel);
    let content: string;
    try {
      content = await readFile(abs, "utf-8");
    } catch {
      continue;
    }
    let tree;
    try {
      tree = chosen.parse(content);
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    walkIdentifiers(tree.rootNode, symbol, rel, lines, hits, maxUsages);
    if (hits.length >= maxUsages) {
      truncated = true;
      break;
    }
  }
  return { usages: Object.freeze(hits), truncated };
}

/**
 * Best-effort inline loader. Mirrors the same dynamic-import surface as
 * code-graph but returns nothing on failure. Cached at module scope.
 */
let _inlineShims: {
  javascript: TreeSitterShim | null;
  typescript: TreeSitterShim | null;
  tsx: TreeSitterShim | null;
} | null = null;

// Indirection wrapper around `await import()`. Calling `import()` with a
// variable specifier means TypeScript doesn't try to statically resolve
// the target — which is exactly what we want for an optional peer dep.
// Mirrors `dynImport()` in code-graph.ts.
async function dynImport(specifier: string): Promise<unknown> {
  return import(specifier);
}

async function loadShimsInline(): Promise<{
  javascript: TreeSitterShim | null;
  typescript: TreeSitterShim | null;
  tsx: TreeSitterShim | null;
}> {
  if (_inlineShims !== null) return _inlineShims;

  type ParserInstance = {
    setLanguage: (lang: unknown) => void;
    parse: (src: string) => { rootNode: TreeSitterNode };
  };
  type ParserCtor = new () => ParserInstance;
  type ParserMod = ParserCtor & { default?: ParserCtor };

  let ParserCtor: ParserCtor | null = null;
  try {
    const mod = (await dynImport("tree-sitter")) as ParserMod;
    ParserCtor = mod.default ?? mod;
  } catch {
    ParserCtor = null;
  }

  let jsLang: unknown = null;
  try {
    const mod = (await dynImport("tree-sitter-javascript")) as { default?: unknown };
    jsLang = mod.default ?? mod;
  } catch {
    jsLang = null;
  }

  let tsLang: unknown = null;
  let tsxLang: unknown = null;
  try {
    const mod = (await dynImport("tree-sitter-typescript")) as {
      typescript?: unknown;
      tsx?: unknown;
      default?: { typescript?: unknown; tsx?: unknown };
    };
    const root = (mod.default ?? mod) as { typescript?: unknown; tsx?: unknown };
    tsLang = root.typescript ?? null;
    tsxLang = root.tsx ?? null;
  } catch {
    tsLang = null;
    tsxLang = null;
  }

  const buildShim = (lang: unknown, name: string): TreeSitterShim | null => {
    if (ParserCtor === null || lang === null) return null;
    const Ctor = ParserCtor;
    const p = new Ctor();
    p.setLanguage(lang);
    return Object.freeze({
      languageName: name,
      parse: (source: string) => p.parse(source),
    });
  };

  const built = {
    javascript: buildShim(jsLang, "javascript"),
    typescript: buildShim(tsLang, "typescript"),
    tsx: buildShim(tsxLang, "tsx"),
  };
  _inlineShims = built;
  return built;
}

function pickShim(
  ext: string,
  shim: {
    javascript: TreeSitterShim | null;
    typescript: TreeSitterShim | null;
    tsx: TreeSitterShim | null;
  },
): TreeSitterShim | null {
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return shim.javascript;
  if (ext === ".ts") return shim.typescript;
  if (ext === ".tsx") return shim.tsx ?? shim.typescript;
  return null;
}

/**
 * Test-only seam. Resetting the inline shim cache lets tests start
 * from a clean process state. Not part of the public API.
 *
 * @internal
 */
export function __resetInlineShimsForTests(): void {
  _inlineShims = null;
}

function walkIdentifiers(
  root: TreeSitterNode,
  symbol: string,
  rel: string,
  lines: readonly string[],
  hits: UsageSite[],
  maxUsages: number,
): void {
  const stack: TreeSitterNode[] = [root];
  while (stack.length > 0) {
    if (hits.length >= maxUsages) return;
    const cur = stack.pop();
    if (!cur) break;
    const t = cur.type;
    if (
      (t === "identifier" ||
        t === "property_identifier" ||
        t === "type_identifier" ||
        t === "shorthand_property_identifier" ||
        t === "shorthand_property_identifier_pattern") &&
      cur.text === symbol
    ) {
      const line = cur.startPosition.row + 1;
      const column = cur.startPosition.column + 1;
      const lineText = lines[cur.startPosition.row] ?? "";
      hits.push(
        Object.freeze({
          path: rel,
          line,
          column,
          preview: trimPreview(lineText),
        }),
      );
    }
    for (let i = cur.children.length - 1; i >= 0; i--) {
      const c = cur.children[i];
      if (c) stack.push(c);
    }
  }
}

// ── ripgrep adapter ──────────────────────────────────────────

async function hasRipgrep(): Promise<boolean> {
  const probe = await execFileNoThrow("which", ["rg"]);
  return probe.exitCode === 0 && probe.stdout.trim().length > 0;
}

async function tryRipgrep(
  symbol: string,
  rootDir: string,
  exts: readonly string[],
  maxUsages: number,
): Promise<RawHits | null> {
  // -w: word boundary
  // --no-heading: file:line:col:text format
  // --column / -n: line numbers + column
  // --color=never: clean output
  // --glob: include only the requested extensions, exclude skip dirs
  // -F: literal string (avoid regex escape footguns in `symbol`)
  const args: string[] = ["-w", "-n", "--column", "--no-heading", "--color=never", "-F"];
  for (const dir of DEFAULT_SKIP_DIRS) {
    args.push("--glob", `!${dir}`);
  }
  for (const ext of exts) {
    args.push("--glob", `*${ext}`);
  }
  args.push("--", symbol, rootDir);
  const out = await execFileNoThrow("rg", args);
  // rg exits 1 when no matches — we treat that as empty, not failure.
  if (out.exitCode !== 0 && out.exitCode !== 1) return null;
  return parseRipgrepOutput(out.stdout, rootDir, maxUsages);
}

function parseRipgrepOutput(stdout: string, rootDir: string, maxUsages: number): RawHits {
  const lines = stdout.split("\n");
  const hits: UsageSite[] = [];
  let truncated = false;
  for (const raw of lines) {
    if (raw.length === 0) continue;
    if (hits.length >= maxUsages) {
      truncated = true;
      break;
    }
    const parts = splitRgLine(raw);
    if (parts === null) continue;
    const { path: abs, line, column, text } = parts;
    const rel = relative(rootDir, abs).split(sep).join("/");
    hits.push(
      Object.freeze({
        path: rel,
        line,
        column,
        preview: trimPreview(text),
      }),
    );
  }
  return { usages: Object.freeze(hits), truncated };
}

function splitRgLine(
  raw: string,
): { path: string; line: number; column: number; text: string } | null {
  // Format: PATH:LINE:COLUMN:TEXT
  // POSIX paths don't usually contain colons; we anchor on `:N:M:`
  // pattern from the right so the LAST two numeric colons are line+col.
  const m = raw.match(/^(.+?):(\d+):(\d+):(.*)$/);
  if (!m) return null;
  const path = m[1] ?? "";
  const lineStr = m[2] ?? "";
  const colStr = m[3] ?? "";
  const text = m[4] ?? "";
  const line = Number(lineStr);
  const column = Number(colStr);
  if (!Number.isFinite(line) || !Number.isFinite(column)) return null;
  return { path, line, column, text };
}

// ── Node-grep adapter (pure fallback) ────────────────────────

async function tryNodeGrep(
  symbol: string,
  rootDir: string,
  exts: readonly string[],
  maxUsages: number,
): Promise<RawHits | null> {
  let files: string[];
  try {
    files = await walkAsync(rootDir, exts);
  } catch {
    return null;
  }
  const hits: UsageSite[] = [];
  let truncated = false;
  const pattern = new RegExp(`\\b${escapeRegex(symbol)}\\b`, "g");
  for (const abs of files) {
    if (hits.length >= maxUsages) {
      truncated = true;
      break;
    }
    let content: string;
    try {
      content = await readFile(abs, "utf-8");
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i] ?? "";
      pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(lineText)) !== null) {
        if (hits.length >= maxUsages) {
          truncated = true;
          break;
        }
        const column = m.index + 1;
        const rel = relative(rootDir, abs).split(sep).join("/");
        hits.push(
          Object.freeze({
            path: rel,
            line: i + 1,
            column,
            preview: trimPreview(lineText),
          }),
        );
      }
      if (truncated) break;
    }
  }
  return { usages: Object.freeze(hits), truncated };
}

async function walkAsync(root: string, exts: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  const stack: string[] = [root];
  const extSet = new Set(exts.map((e) => e.toLowerCase()));
  const skipDirs = new Set(DEFAULT_SKIP_DIRS);
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) break;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      // Skip dotfiles / dot-dirs (parallels code-graph's walker).
      if (name.startsWith(".")) continue;
      if (skipDirs.has(name)) continue;
      const full = join(dir, name);
      let s;
      try {
        s = await stat(full);
      } catch {
        continue;
      }
      if (s.isDirectory()) {
        stack.push(full);
      } else if (s.isFile() && extSet.has(extname(full).toLowerCase())) {
        out.push(full);
      }
    }
  }
  return out;
}

// ── Helpers ─────────────────────────────────────────────────

function extensionsFor(languages?: readonly Language[]): readonly string[] {
  if (!languages || languages.length === 0) return ALL_DEFAULT_EXTS;
  const out: string[] = [];
  for (const lang of languages) {
    for (const ext of LANG_EXTENSIONS[lang]) {
      if (!out.includes(ext)) out.push(ext);
    }
  }
  return out;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimPreview(line: string): string {
  // Trim outer whitespace then cap to 120 cells. We measure by code
  // units, not grapheme cells — full Unicode width is out of scope here
  // but the cap keeps console output from wrapping on terminal widths
  // we care about (80-160 cols).
  //
  // Slice-then-trim because a 120-char slice can land on a space (e.g.
  // when the trimmed source is `x x x x ...` and char 120 is a space).
  // Trimming again guarantees `preview === preview.trim()` regardless
  // of where the slice point lands.
  const trimmed = line.trim();
  if (trimmed.length <= 120) return trimmed;
  return trimmed.slice(0, 120).trim();
}

/**
 * Wrap the raw engine output in the public BlastRadiusResult shape.
 * This is where the "LOW USAGE" warning rule fires.
 */
function finalize(
  symbol: string,
  usages: readonly UsageSite[],
  truncated: boolean,
  maxUsages: number,
): BlastRadiusResult {
  const fileCount = countDistinctFiles(usages);
  const warning =
    usages.length <= 1 ? `LOW USAGE: ≤ 1 usage of ${symbol} across ${fileCount} files` : null;
  // Apply the maxUsages cap defensively in case an engine forgot.
  const safeUsages = usages.length > maxUsages ? Object.freeze(usages.slice(0, maxUsages)) : usages;
  const safeTruncated = truncated || usages.length > maxUsages;
  return Object.freeze({
    symbol,
    usages: safeUsages,
    truncated: safeTruncated,
    warning,
  });
}

function countDistinctFiles(usages: readonly UsageSite[]): number {
  const set = new Set<string>();
  for (const u of usages) set.add(u.path);
  return set.size;
}

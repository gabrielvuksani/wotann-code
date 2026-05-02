/**
 * code-graph — port of abhigyanpatwari/GitNexus.
 *
 * GitNexus parses a repo into a `{nodes, edges}` symbol graph using
 * tree-sitter. Tree-sitter is not in the WOTANN dep set, so this
 * module ships two paths:
 *   - buildWithTreeSitter(): caller-supplied parser. Honest stub when
 *     no parser is given (QB#6 — typed failure with hint).
 *   - buildWithGrep(): pure-Node regex fallback for TS/JS/Py/Go.
 * Persistence: `~/.wotann/code-graph.json` via atomicWriteJson.
 *
 * Quality bars: stateless (Bar #7), wired persistence (Bar #19).
 */

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { extname, join, relative, basename } from "node:path";
import { atomicWriteJson } from "../utils/atomic-write.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// ── Public types ───────────────────────────────────────────────

export type SymbolKind = "function" | "class" | "type" | "interface" | "module";
export type EdgeKind = "imports" | "calls" | "extends" | "implements" | "contains";

export interface CodeNode {
  readonly id: string;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly path: string;
  readonly line: number;
}

export interface CodeEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
}

export interface CodeGraph {
  readonly nodes: readonly CodeNode[];
  readonly edges: readonly CodeEdge[];
  readonly stats: Readonly<{
    files: number;
    nodes: number;
    edges: number;
    builtAt: string;
    builder: "tree-sitter" | "grep";
  }>;
}

export interface BuildOptions {
  /** Extensions to scan. Default: TS/JS/Py/Go. */
  readonly extensions?: readonly string[];
  /** Hard cap on files (default 10000). */
  readonly maxFiles?: number;
  /** Skip directories whose name matches any entry. */
  readonly skipDirs?: readonly string[];
}

export interface BuildOk {
  readonly ok: true;
  readonly graph: CodeGraph;
}
export interface BuildErr {
  readonly ok: false;
  readonly error: string;
  readonly hint?: string;
}
export type BuildResult = BuildOk | BuildErr;

// ── Tree-sitter integration (caller-supplied) ─────────────────

/** Narrow tree-sitter shim — caller supplies a parser; we never import. */
export interface TreeSitterShim {
  readonly languageName: string;
  parse(source: string): { rootNode: TreeSitterNode };
}

export interface TreeSitterNode {
  readonly type: string;
  readonly text: string;
  readonly startPosition: { row: number; column: number };
  readonly children: readonly TreeSitterNode[];
}

// ── Defaults ───────────────────────────────────────────────────

const DEFAULT_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".py", ".go"];
const DEFAULT_SKIP_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "vendor",
];
const DEFAULT_MAX_FILES = 10_000;

// ── File walker ───────────────────────────────────────────────

function walkSync(
  root: string,
  exts: ReadonlySet<string>,
  skipDirs: ReadonlySet<string>,
  maxFiles: number,
): readonly string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0 && out.length < maxFiles) {
    const dir = stack.pop();
    if (!dir) break;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (out.length >= maxFiles) break;
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      let s;
      try {
        s = statSync(full);
      } catch {
        continue;
      }
      if (s.isDirectory()) {
        if (skipDirs.has(name)) continue;
        stack.push(full);
      } else if (s.isFile() && exts.has(extname(full).toLowerCase())) {
        out.push(full);
      }
    }
  }
  return out;
}

// ── Grep-based builder (no external deps) ─────────────────────

interface LangRules {
  readonly nodeRules: readonly { readonly pattern: RegExp; readonly kind: SymbolKind }[];
  readonly importRule: { readonly pattern: RegExp; readonly groups: readonly number[] };
}

const JS_RULES: LangRules = {
  nodeRules: [
    { pattern: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: "function" },
    { pattern: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
    { pattern: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface" },
    { pattern: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/, kind: "type" },
    {
      pattern: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?\(/,
      kind: "function",
    },
  ],
  importRule: { pattern: /^\s*import\s+(?:[^"']*from\s+)?["']([^"']+)["']/, groups: [1] },
};
const PY_RULES: LangRules = {
  nodeRules: [
    { pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/, kind: "function" },
    { pattern: /^\s*class\s+([A-Za-z_][\w]*)/, kind: "class" },
  ],
  importRule: {
    pattern: /^\s*(?:from\s+([A-Za-z_.][\w.]*)\s+import|import\s+([A-Za-z_.][\w.]*))/,
    groups: [1, 2],
  },
};
const GO_RULES: LangRules = {
  nodeRules: [
    { pattern: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/, kind: "function" },
    { pattern: /^\s*type\s+([A-Za-z_][\w]*)\s+(?:struct|interface)/, kind: "type" },
  ],
  importRule: { pattern: /^\s*(?:import\s+["']([^"']+)["']|"([^"]+)")/, groups: [1, 2] },
};

const RULES_BY_EXT: Readonly<Record<string, LangRules>> = {
  ".ts": JS_RULES,
  ".tsx": JS_RULES,
  ".js": JS_RULES,
  ".jsx": JS_RULES,
  ".py": PY_RULES,
  ".go": GO_RULES,
};

function parseFileWithGrep(
  filePath: string,
  rootDir: string,
  nodes: CodeNode[],
  edges: CodeEdge[],
): void {
  let content: string;
  try {
    content = readFileSync(filePath, "utf-8");
  } catch {
    return;
  }
  const rel = relative(rootDir, filePath);
  const rules = RULES_BY_EXT[extname(filePath).toLowerCase()];
  if (!rules) return;
  nodes.push({ id: rel, name: basename(rel), kind: "module", path: rel, line: 0 });

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const rule of rules.nodeRules) {
      const m = line.match(rule.pattern);
      const name = m?.[1] ?? "";
      if (name.length > 0) {
        nodes.push({ id: `${rel}::${name}`, name, kind: rule.kind, path: rel, line: i + 1 });
      }
    }
    const im = line.match(rules.importRule.pattern);
    if (im) {
      for (const g of rules.importRule.groups) {
        const target = im[g];
        if (target && target.length > 0) {
          edges.push({ from: rel, to: target, kind: "imports" });
          break;
        }
      }
    }
  }
}

export function buildWithGrep(rootDir: string, options: BuildOptions = {}): BuildResult {
  if (!existsSync(rootDir)) {
    return { ok: false, error: `rootDir does not exist: ${rootDir}` };
  }
  const exts = new Set((options.extensions ?? DEFAULT_EXTENSIONS).map((e) => e.toLowerCase()));
  const skipDirs = new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS);
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const files = walkSync(rootDir, exts, skipDirs, maxFiles);
  const nodes: CodeNode[] = [];
  const edges: CodeEdge[] = [];
  for (const f of files) parseFileWithGrep(f, rootDir, nodes, edges);
  const graph: CodeGraph = {
    nodes,
    edges,
    stats: {
      files: files.length,
      nodes: nodes.length,
      edges: edges.length,
      builtAt: new Date().toISOString(),
      builder: "grep",
    },
  };
  return { ok: true, graph };
}

/** Tree-sitter path. Caller supplies a parser; honest stub when null (QB#6). */
export function buildWithTreeSitter(
  _rootDir: string,
  parser: TreeSitterShim | null,
  _options: BuildOptions = {},
): BuildResult {
  if (!parser) {
    return {
      ok: false,
      error: "tree-sitter parser not supplied",
      hint: "Install tree-sitter and call buildWithTreeSitter(rootDir, parser). Or use buildWithGrep().",
    };
  }
  // Caller has a parser but full tree-sitter walking + edge inference is
  // beyond a single-file ≤300 LOC port. Honest signal that this lane is
  // wired but not yet implemented.
  return {
    ok: false,
    error: "buildWithTreeSitter is a wired stub — supply your own walker via TreeSitterShim",
    hint: "Use buildWithGrep for the dependency-free heuristic builder.",
  };
}

// ── Persistence ────────────────────────────────────────────────

/** Default file path used by save/load. Honors WOTANN_HOME. */
export function defaultGraphPath(): string {
  return resolveWotannHomeSubdir("code-graph.json");
}

export async function saveCodeGraph(graph: CodeGraph, path?: string): Promise<string> {
  const target = path ?? defaultGraphPath();
  await atomicWriteJson(target, graph, { fsync: false });
  return target;
}

export function loadCodeGraph(path?: string): CodeGraph | null {
  const target = path ?? defaultGraphPath();
  if (!existsSync(target)) return null;
  try {
    const raw = readFileSync(target, "utf-8");
    return JSON.parse(raw) as CodeGraph;
  } catch {
    return null;
  }
}

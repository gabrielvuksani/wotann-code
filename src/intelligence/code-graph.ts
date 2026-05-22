/**
 * code-graph — port of abhigyanpatwari/GitNexus.
 *
 * GitNexus parses a repo into a `{nodes, edges}` symbol graph using
 * tree-sitter. Tree-sitter is an OPTIONAL peer dep — this module
 * ships three paths:
 *   - buildWithTreeSitter() with `parser === undefined`: auto-detect.
 *     Dynamic-imports `tree-sitter`, `tree-sitter-javascript`,
 *     `tree-sitter-typescript`. If any is missing, returns
 *     `{ok:false, error:"tree-sitter-not-installed", ...}`.
 *     Enable by running:
 *       npm install --save-optional tree-sitter tree-sitter-javascript tree-sitter-typescript
 *   - buildWithTreeSitter() with explicit shim: caller-supplied parser
 *     (back-compat — host environments can plug in any tree-sitter
 *     binding without WOTANN owning the dep).
 *   - buildWithTreeSitter() with `parser === null`: honest "not
 *     supplied" stub (QB#6 — typed failure with hint).
 *   - buildWithGrep(): pure-Node regex fallback for TS/JS/Py/Go.
 *
 * Tree-sitter API references (cited so future maintainers can find
 * the surface we depend on without re-reading the bindings):
 *   - node-tree-sitter (main JS binding):
 *       https://github.com/tree-sitter/node-tree-sitter
 *       https://www.npmjs.com/package/tree-sitter
 *     Public surface used here: `new Parser()`, `parser.setLanguage(lang)`,
 *     `parser.parse(source) -> Tree`, `tree.rootNode -> SyntaxNode`.
 *   - tree-sitter-javascript: https://github.com/tree-sitter/tree-sitter-javascript
 *   - tree-sitter-typescript: https://github.com/tree-sitter/tree-sitter-typescript
 *     Exports two languages: `typescript` and `tsx`. Both consumed below.
 *   - SyntaxNode docs:
 *       https://tree-sitter.github.io/tree-sitter/using-parsers#syntax-nodes
 *     Properties used: `type`, `text`, `startPosition.{row,column}`,
 *     `children`, `childForFieldName(name)`, `namedChildren`.
 *   - Grammar node-type taxonomy (the type strings we match against):
 *       https://github.com/tree-sitter/tree-sitter-javascript/blob/master/src/node-types.json
 *       https://github.com/tree-sitter/tree-sitter-typescript/blob/master/typescript/src/node-types.json
 *
 * Persistence: `~/.wotann/code-graph.json` via atomicWriteJson.
 *
 * Quality bars: stateless (Bar #7), wired persistence (Bar #19),
 * immutable cache (set-once parser registry), honest per-file failure
 * (one parse throw does not abort the whole build).
 */

import { readdirSync, readFileSync, statSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, relative, basename } from "node:path";
import { atomicWriteJson } from "../utils/atomic-write.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import Database from "better-sqlite3";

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

export interface CodeGraphQueryResult {
  readonly node: CodeNode;
  readonly edges: readonly CodeEdge[];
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

// ── Tree-sitter walker ────────────────────────────────────────
//
// Tree-sitter is loaded via dynamic import so a missing dep does NOT
// break consumers of this module. The shim registry is built once,
// cached at module scope, and never mutated after assignment (QB:
// immutable parser instances).
interface ParserCache {
  readonly attempted: true;
  readonly parsers: Readonly<Record<string, TreeSitterShim>>;
  readonly missing: readonly string[];
}

// Module-scoped, write-once. We never re-assign after the first non-null
// value, so the cache behaves like a frozen singleton.
let _cachedParsers: ParserCache | null = null;

// Spec-safe dynamic import. Wrapped in a separate function so callers
// can mock it in tests if needed, and so any future tsc-emit quirks
// stay contained to this one site.
async function dynImport(specifier: string): Promise<unknown> {
  return import(specifier);
}

/**
 * Lazily load `tree-sitter`, `tree-sitter-javascript`, and
 * `tree-sitter-typescript`. Caches the result (success or failure)
 * so we only pay the import cost once per process.
 */
async function loadTreeSitterParsers(): Promise<ParserCache> {
  if (_cachedParsers !== null) return _cachedParsers;
  const missing: string[] = [];
  const parsers: Record<string, TreeSitterShim> = {};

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
    missing.push("tree-sitter");
  }

  let jsLang: unknown = null;
  try {
    const mod = (await dynImport("tree-sitter-javascript")) as {
      default?: unknown;
    };
    jsLang = mod.default ?? mod;
  } catch {
    missing.push("tree-sitter-javascript");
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
    if (tsLang === null && tsxLang === null) {
      missing.push("tree-sitter-typescript (missing typescript/tsx exports)");
    }
  } catch {
    missing.push("tree-sitter-typescript");
  }

  if (ParserCtor !== null) {
    const Ctor = ParserCtor;
    const buildShim = (lang: unknown, name: string): TreeSitterShim => {
      const p = new Ctor();
      p.setLanguage(lang);
      return Object.freeze({
        languageName: name,
        parse: (source: string) => p.parse(source),
      });
    };
    if (jsLang !== null) {
      const shim = buildShim(jsLang, "javascript");
      parsers[".js"] = shim;
      parsers[".jsx"] = shim;
    }
    if (tsLang !== null) parsers[".ts"] = buildShim(tsLang, "typescript");
    if (tsxLang !== null) parsers[".tsx"] = buildShim(tsxLang, "tsx");
  }

  const cache: ParserCache = Object.freeze({
    attempted: true as const,
    parsers: Object.freeze(parsers),
    missing: Object.freeze(missing.slice()),
  });
  // Write-once. The cache is immutable from here on.
  _cachedParsers = cache;
  return cache;
}

/**
 * Reset the parser cache. Test-only seam so a clean process state can
 * be simulated. NOT part of the public API contract.
 *
 * @internal
 */
export function __resetTreeSitterCacheForTests(): void {
  _cachedParsers = null;
}

// ── AST → CodeGraph adapter ──────────────────────────────────

/**
 * Best-effort name extraction. Tree-sitter exposes named children
 * via the grammar's field names; we read the `name` field first
 * and fall back to the first identifier child.
 */
function nodeName(node: TreeSitterNode): string {
  const enriched = node as TreeSitterNode & {
    childForFieldName?: (name: string) => TreeSitterNode | null;
  };
  const named = enriched.childForFieldName?.("name");
  if (named && typeof named.text === "string") return named.text;
  for (const child of node.children) {
    if (
      child.type === "identifier" ||
      child.type === "property_identifier" ||
      child.type === "type_identifier"
    ) {
      return child.text;
    }
  }
  return "";
}

/**
 * Walk the AST emitting nodes/edges. The walker is structural — it
 * does NOT mutate the input tree and pushes new CodeNode/CodeEdge
 * records onto the supplied arrays (consumed by the caller).
 *
 * Supported node types (intersection of JS + TS grammars):
 *   - function_declaration         → function
 *   - generator_function_declaration → function
 *   - class_declaration            → class + methods (method_definition)
 *   - method_definition            → function (inside class)
 *   - interface_declaration (TS)   → interface
 *   - type_alias_declaration (TS)  → type
 *   - lexical_declaration (const/let) holding arrow_function
 *     or function_expression       → function
 *   - import_statement             → imports edge
 *   - export_statement w/ source   → imports edge (re-export)
 */
function walkAst(node: TreeSitterNode, rel: string, nodes: CodeNode[], edges: CodeEdge[]): void {
  const stack: TreeSitterNode[] = [node];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) break;
    const type = cur.type;
    const line = cur.startPosition.row + 1;

    if (type === "function_declaration" || type === "generator_function_declaration") {
      const name = nodeName(cur);
      if (name) nodes.push({ id: `${rel}::${name}`, name, kind: "function", path: rel, line });
    } else if (type === "class_declaration") {
      const name = nodeName(cur);
      if (name) nodes.push({ id: `${rel}::${name}`, name, kind: "class", path: rel, line });
    } else if (type === "method_definition") {
      const name = nodeName(cur);
      if (name) nodes.push({ id: `${rel}::${name}`, name, kind: "function", path: rel, line });
    } else if (type === "interface_declaration") {
      const name = nodeName(cur);
      if (name) nodes.push({ id: `${rel}::${name}`, name, kind: "interface", path: rel, line });
    } else if (type === "type_alias_declaration") {
      const name = nodeName(cur);
      if (name) nodes.push({ id: `${rel}::${name}`, name, kind: "type", path: rel, line });
    } else if (type === "lexical_declaration" || type === "variable_declaration") {
      // const foo = () => …  /  const foo = function() {…}
      for (const child of cur.children) {
        if (child.type !== "variable_declarator") continue;
        let bindingName = "";
        let hasFunctionInit = false;
        for (const sub of child.children) {
          if (sub.type === "identifier" && bindingName === "") bindingName = sub.text;
          if (sub.type === "arrow_function" || sub.type === "function_expression") {
            hasFunctionInit = true;
          }
        }
        if (bindingName && hasFunctionInit) {
          nodes.push({
            id: `${rel}::${bindingName}`,
            name: bindingName,
            kind: "function",
            path: rel,
            line: child.startPosition.row + 1,
          });
        }
      }
    } else if (type === "import_statement" || type === "export_statement") {
      const sourceText = extractStringLiteral(cur);
      if (sourceText) edges.push({ from: rel, to: sourceText, kind: "imports" });
    }

    // Descend (right-to-left so iteration is left-to-right after pop).
    for (let i = cur.children.length - 1; i >= 0; i--) {
      const c = cur.children[i];
      if (c) stack.push(c);
    }
  }
}

function extractStringLiteral(node: TreeSitterNode): string | null {
  const stack: TreeSitterNode[] = [node];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) break;
    if (cur.type === "string_fragment") return cur.text;
    for (const child of cur.children) stack.push(child);
  }
  // Fallback: regex strip on the node's full text.
  const m = node.text.match(/["'`]([^"'`]+)["'`]/);
  return m ? (m[1] ?? null) : null;
}

function parseFileWithTreeSitter(
  filePath: string,
  rootDir: string,
  parsers: Readonly<Record<string, TreeSitterShim>>,
  nodes: CodeNode[],
  edges: CodeEdge[],
  parseErrors: { file: string; reason: string }[],
): void {
  const ext = extname(filePath).toLowerCase();
  const shim = parsers[ext];
  if (!shim) return;
  let content: string;
  try {
    content = readFileSync(filePath, "utf-8");
  } catch {
    return;
  }
  const rel = relative(rootDir, filePath);
  nodes.push({ id: rel, name: basename(rel), kind: "module", path: rel, line: 0 });
  try {
    const tree = shim.parse(content);
    walkAst(tree.rootNode, rel, nodes, edges);
  } catch (err) {
    // Honest fallback: one bad file does not abort the build.
    const reason = err instanceof Error ? err.message : String(err);
    parseErrors.push({ file: rel, reason });
    console.warn(`[code-graph] tree-sitter parse failed for ${rel}: ${reason}`);
  }
}

/**
 * Tree-sitter path.
 *
 * Modes (chosen by the value of `parser`):
 *   - `undefined` (omitted): auto-detect via dynamic import. If
 *     tree-sitter and its grammar packages are not installed,
 *     returns `{ok:false, error:"tree-sitter-not-installed"}`.
 *   - `null`: honest "not supplied" stub (QB#6, preserved for
 *     back-compat with callers that pass an explicit null).
 *   - `TreeSitterShim`: caller-supplied parser (host plugs in any
 *     binding satisfying our minimal shim interface).
 *
 * To enable the auto-detect path:
 *   npm install --save-optional tree-sitter tree-sitter-javascript tree-sitter-typescript
 */
export async function buildWithTreeSitter(
  rootDir: string,
  parser?: TreeSitterShim | null,
  options: BuildOptions = {},
): Promise<BuildResult> {
  if (parser === null) {
    return {
      ok: false,
      error: "tree-sitter parser not supplied",
      hint: "Install tree-sitter and call buildWithTreeSitter(rootDir) for auto-detect, or pass a TreeSitterShim. Or use buildWithGrep().",
    };
  }
  if (!existsSync(rootDir)) {
    return { ok: false, error: `rootDir does not exist: ${rootDir}` };
  }

  // Build the parser registry. If an explicit shim was supplied, use
  // it for ALL JS/TS extensions. Otherwise auto-detect.
  let parsers: Readonly<Record<string, TreeSitterShim>>;
  if (parser !== undefined) {
    const shim = parser;
    parsers = Object.freeze({
      ".js": shim,
      ".jsx": shim,
      ".ts": shim,
      ".tsx": shim,
    });
  } else {
    const cache = await loadTreeSitterParsers();
    if (Object.keys(cache.parsers).length === 0) {
      return {
        ok: false,
        error: "tree-sitter-not-installed",
        hint: `Run: npm install --save-optional tree-sitter tree-sitter-javascript tree-sitter-typescript. Missing: ${cache.missing.join(", ")}. Fallback: use buildWithGrep().`,
      };
    }
    parsers = cache.parsers;
  }

  const exts = new Set((options.extensions ?? Object.keys(parsers)).map((e) => e.toLowerCase()));
  // Restrict to extensions the registry can actually parse.
  for (const e of Array.from(exts)) {
    if (!parsers[e]) exts.delete(e);
  }
  if (exts.size === 0) {
    return {
      ok: false,
      error: "no parseable extensions for tree-sitter path",
      hint: `Available: ${Object.keys(parsers).join(", ")}`,
    };
  }
  const skipDirs = new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS);
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const files = walkSync(rootDir, exts, skipDirs, maxFiles);

  const nodes: CodeNode[] = [];
  const edges: CodeEdge[] = [];
  const parseErrors: { file: string; reason: string }[] = [];
  for (const f of files) {
    parseFileWithTreeSitter(f, rootDir, parsers, nodes, edges, parseErrors);
  }
  const graph: CodeGraph = {
    nodes,
    edges,
    stats: {
      files: files.length,
      nodes: nodes.length,
      edges: edges.length,
      builtAt: new Date().toISOString(),
      builder: "tree-sitter",
    },
  };
  return { ok: true, graph };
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

// ── Query helpers ───────────────────────────────────────────────

export function findCodeGraphNode(graph: CodeGraph, query: string): CodeNode | null {
    const q = query.trim();
    if (!q) return null;
    return (
      graph.nodes.find((node) => node.id === q) ??
      graph.nodes.find((node) => node.name === q) ??
      graph.nodes.find((node) => node.path === q) ??
      graph.nodes.find((node) => node.id.includes(q) || node.name.includes(q)) ??
      null
    );
}

export function codegraphCallers(graph: CodeGraph, query: string): readonly CodeGraphQueryResult[] {
    const node = findCodeGraphNode(graph, query);
    if (!node) return [];
    const out: CodeGraphQueryResult[] = [];
    for (const edge of graph.edges) {
      if (edge.to !== node.id && edge.to !== node.name && edge.to !== node.path) continue;
      const source = findCodeGraphNode(graph, edge.from);
      if (source) out.push({ node: source, edges: [edge] });
    }
    return out;
}

export function codegraphCallees(graph: CodeGraph, query: string): readonly CodeGraphQueryResult[] {
    const node = findCodeGraphNode(graph, query);
    if (!node) return [];
    const out: CodeGraphQueryResult[] = [];
    for (const edge of graph.edges) {
      if (edge.from !== node.id && edge.from !== node.name && edge.from !== node.path) continue;
      const target = findCodeGraphNode(graph, edge.to);
      if (target) out.push({ node: target, edges: [edge] });
    }
    return out;
}

export function codegraphImpact(graph: CodeGraph, query: string): readonly CodeGraphQueryResult[] {
    const seen = new Set<string>();
    const out: CodeGraphQueryResult[] = [];
    const queue = [...codegraphCallers(graph, query)];
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item || seen.has(item.node.id)) continue;
      seen.add(item.node.id);
      out.push(item);
      queue.push(...codegraphCallers(graph, item.node.id));
}
    return out;
  }

export function codegraphExplore(
    graph: CodeGraph,
    query: string,
    limit = 20,
): readonly CodeGraphQueryResult[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return graph.nodes
      .filter(
        (node) =>
          node.name.toLowerCase().includes(q) ||
          node.path.toLowerCase().includes(q) ||
          node.kind.toLowerCase().includes(q),
      )
      .slice(0, Math.max(1, limit))
      .map((node) => ({ node, edges: graph.edges.filter((edge) => edge.from === node.id) }));
}

// ── SQLite/FTS5 persistence ────────────────────────────────────

export function defaultGraphSqlitePath(): string {
    return resolveWotannHomeSubdir("code-graph.sqlite");
}

export function saveCodeGraphSqlite(graph: CodeGraph, path = defaultGraphSqlitePath()): string {
    mkdirSync(dirnameFor(path), { recursive: true });
    const db = new Database(path);
    try {
      db.pragma("journal_mode = WAL");
      db.exec(`
        CREATE TABLE IF NOT EXISTS code_nodes (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          path TEXT NOT NULL,
          line INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS code_edges (
          rowid INTEGER PRIMARY KEY,
          source TEXT NOT NULL,
          target TEXT NOT NULL,
          kind TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS code_nodes_fts
          USING fts5(id, name, kind, path, content='code_nodes', content_rowid='rowid');
      `);
      const insertNode = db.prepare(
        "INSERT OR REPLACE INTO code_nodes (id, name, kind, path, line) VALUES (?, ?, ?, ?, ?)",
      );
      const insertEdge = db.prepare(
        "INSERT INTO code_edges (source, target, kind) VALUES (?, ?, ?)",
      );
      const tx = db.transaction(() => {
        db.exec("DELETE FROM code_edges; DELETE FROM code_nodes; DELETE FROM code_nodes_fts;");
        for (const node of graph.nodes) {
          insertNode.run(node.id, node.name, node.kind, node.path, node.line);
          db.prepare(
            "INSERT INTO code_nodes_fts (id, name, kind, path) VALUES (?, ?, ?, ?)",
          ).run(node.id, node.name, node.kind, node.path);
}
        for (const edge of graph.edges) insertEdge.run(edge.from, edge.to, edge.kind);
      });
      tx();
    } finally {
      db.close();
    }
    return path;
  }

export function loadCodeGraphSqlite(path = defaultGraphSqlitePath()): CodeGraph | null {
    if (!existsSync(path)) return null;
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const nodes = db
        .prepare("SELECT id, name, kind, path, line FROM code_nodes ORDER BY path, line")
        .all() as CodeNode[];
      const edges = db
        .prepare("SELECT source as 'from', target as 'to', kind FROM code_edges ORDER BY rowid")
        .all() as CodeEdge[];
      return {
        nodes,
        edges,
        stats: {
          files: new Set(nodes.map((node) => node.path)).size,
          nodes: nodes.length,
          edges: edges.length,
          builtAt: new Date(0).toISOString(),
          builder: "grep",
        },
      };
    } finally {
      db.close();
}
  }

function dirnameFor(path: string): string {
    const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return index === -1 ? "." : path.slice(0, index);
}

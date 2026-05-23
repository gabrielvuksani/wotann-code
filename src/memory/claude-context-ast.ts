import { createHash } from "node:crypto";
import { extname } from "node:path";

import type { TreeSitterNode, TreeSitterShim } from "../intelligence/code-graph.js";

export type ClaudeContextAstChunkKind =
  | "module"
  | "function"
  | "class"
  | "interface"
  | "type"
  | "method"
  | "struct"
  | "enum"
  | "trait"
  | "impl";

export type ClaudeContextAstMode = "tree-sitter" | "lexical-fallback";

export interface ClaudeContextAstChunk {
  readonly id: string;
  readonly path: string;
  readonly language: string;
  readonly kind: ClaudeContextAstChunkKind;
  readonly symbol: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly mode: ClaudeContextAstMode;
  readonly embedding?: readonly number[];
}

export interface ClaudeContextAstDiagnostic {
  readonly code: "empty-source" | "parser-missing" | "parse-failed" | "fallback-used";
  readonly message: string;
}

export interface ClaudeContextAstStats {
  readonly path: string;
  readonly language: string;
  readonly mode: ClaudeContextAstMode;
  readonly chunks: number;
  readonly embedded: number;
  readonly stored: number;
}

export interface ClaudeContextAstResult {
  readonly chunks: readonly ClaudeContextAstChunk[];
  readonly diagnostics: readonly ClaudeContextAstDiagnostic[];
  readonly stats: ClaudeContextAstStats;
}

export interface ClaudeContextAstVectorStore {
  upsert(id: string, vector: readonly number[]): void | Promise<void>;
}

export interface ClaudeContextAstOptions {
  readonly parser?: TreeSitterShim | Readonly<Record<string, TreeSitterShim>> | null;
  readonly maxChunkLines?: number;
  readonly maxChunkChars?: number;
  readonly overlapLines?: number;
  readonly minChunkChars?: number;
  readonly embed?: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;
  readonly vectorStore?: ClaudeContextAstVectorStore;
}

interface CandidateChunk {
  readonly kind: ClaudeContextAstChunkKind;
  readonly symbol: string;
  readonly startLine: number;
  readonly text: string;
  readonly mode: ClaudeContextAstMode;
}

const DEFAULT_MAX_CHUNK_LINES = 120;
const DEFAULT_MAX_CHUNK_CHARS = 12_000;
const DEFAULT_OVERLAP_LINES = 8;
const DEFAULT_MIN_CHUNK_CHARS = 1;

const LANGUAGE_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "jsx",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".swift": "swift",
});

const TREE_SITTER_BOUNDARIES: Readonly<Record<string, ClaudeContextAstChunkKind>> = Object.freeze({
  function_declaration: "function",
  generator_function_declaration: "function",
  function_definition: "function",
  function_item: "function",
  method_definition: "method",
  method_declaration: "method",
  method_definition_list: "method",
  class_declaration: "class",
  class_definition: "class",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  type_declaration: "type",
  struct_item: "struct",
  enum_item: "enum",
  trait_item: "trait",
  impl_item: "impl",
  mod_item: "module",
});

const FALLBACK_RULES: readonly {
  readonly pattern: RegExp;
  readonly kind: ClaudeContextAstChunkKind;
  readonly symbolGroup: number;
}[] = Object.freeze([
  { pattern: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: "function", symbolGroup: 1 },
  { pattern: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class", symbolGroup: 1 },
  { pattern: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: "interface", symbolGroup: 1 },
  { pattern: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/, kind: "type", symbolGroup: 1 },
  {
    pattern: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?\(/,
    kind: "function",
    symbolGroup: 1,
  },
  { pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/, kind: "function", symbolGroup: 1 },
  { pattern: /^\s*class\s+([A-Za-z_][\w]*)/, kind: "class", symbolGroup: 1 },
  { pattern: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/, kind: "function", symbolGroup: 1 },
  { pattern: /^\s*type\s+([A-Za-z_][\w]*)\s+(?:struct|interface)/, kind: "type", symbolGroup: 1 },
  { pattern: /^\s*(?:pub\s+)?fn\s+([A-Za-z_][\w]*)/, kind: "function", symbolGroup: 1 },
  { pattern: /^\s*(?:pub\s+)?struct\s+([A-Za-z_][\w]*)/, kind: "struct", symbolGroup: 1 },
  { pattern: /^\s*(?:pub\s+)?enum\s+([A-Za-z_][\w]*)/, kind: "enum", symbolGroup: 1 },
  { pattern: /^\s*(?:pub\s+)?trait\s+([A-Za-z_][\w]*)/, kind: "trait", symbolGroup: 1 },
  { pattern: /^\s*impl(?:\s+[A-Za-z_][\w]*)?/, kind: "impl", symbolGroup: 0 },
]);

export async function chunkClaudeContextAst(
  path: string,
  source: string,
  options: ClaudeContextAstOptions = {},
): Promise<ClaudeContextAstResult> {
  const language = languageForPath(path);
  const diagnostics: ClaudeContextAstDiagnostic[] = [];
  const normalized = source.replace(/\r\n?/g, "\n");
  if (normalized.trim().length === 0) {
    const emptyStats = freezeStats(path, language, "lexical-fallback", 0, 0, 0);
    return Object.freeze({
      chunks: Object.freeze([]),
      diagnostics: Object.freeze([
        { code: "empty-source" as const, message: "Source is empty after trimming whitespace." },
      ]),
      stats: emptyStats,
    });
  }

  const parser = resolveParser(path, options.parser);
  let candidates: readonly CandidateChunk[];
  let mode: ClaudeContextAstMode;

  if (parser) {
    try {
      const tree = parser.parse(normalized);
      candidates = treeSitterCandidates(tree.rootNode);
      mode = "tree-sitter";
      if (candidates.length === 0) {
        diagnostics.push({
          code: "fallback-used",
          message: "Tree-sitter parser produced no semantic boundaries; used lexical fallback.",
        });
        candidates = fallbackCandidates(normalized);
        mode = "lexical-fallback";
      }
    } catch (error) {
      diagnostics.push({
        code: "parse-failed",
        message: error instanceof Error ? error.message : String(error),
      });
      candidates = fallbackCandidates(normalized);
      mode = "lexical-fallback";
    }
  } else {
    diagnostics.push({
      code: "parser-missing",
      message: "No tree-sitter parser supplied for this extension; used lexical fallback.",
    });
    candidates = fallbackCandidates(normalized);
    mode = "lexical-fallback";
  }

  const chunks = buildChunks(path, language, candidates, normalized, {
    maxChunkLines: options.maxChunkLines ?? DEFAULT_MAX_CHUNK_LINES,
    maxChunkChars: options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS,
    overlapLines: options.overlapLines ?? DEFAULT_OVERLAP_LINES,
    minChunkChars: options.minChunkChars ?? DEFAULT_MIN_CHUNK_CHARS,
  });
  const embedded = options.embed ? await embedChunks(chunks, options.embed) : chunks;
  const stored = options.vectorStore
    ? await storeChunkEmbeddings(embedded, options.vectorStore)
    : 0;

  return Object.freeze({
    chunks: Object.freeze(embedded),
    diagnostics: Object.freeze(diagnostics),
    stats: freezeStats(path, language, mode, embedded.length, countEmbedded(embedded), stored),
  });
}

export async function indexClaudeContextAst(
  path: string,
  source: string,
  options: ClaudeContextAstOptions & {
    readonly embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;
    readonly vectorStore: ClaudeContextAstVectorStore;
  },
): Promise<ClaudeContextAstResult> {
  return chunkClaudeContextAst(path, source, options);
}

function resolveParser(
  path: string,
  parser: ClaudeContextAstOptions["parser"],
): TreeSitterShim | null {
  if (!parser) return null;
  if (isTreeSitterShim(parser)) return parser;
  const ext = extname(path).toLowerCase();
  const language = languageForPath(path);
  return parser[ext] ?? parser[language] ?? null;
}

function isTreeSitterShim(value: unknown): value is TreeSitterShim {
  return (
    typeof value === "object" &&
    value !== null &&
    "parse" in value &&
    typeof (value as { readonly parse?: unknown }).parse === "function"
  );
}

function languageForPath(path: string): string {
  return LANGUAGE_BY_EXT[extname(path).toLowerCase()] ?? "text";
}

function treeSitterCandidates(root: TreeSitterNode): readonly CandidateChunk[] {
  const candidates: CandidateChunk[] = [];
  const stack: TreeSitterNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    const kind = TREE_SITTER_BOUNDARIES[node.type];
    if (kind && node.text.trim().length > 0) {
      candidates.push({
        kind,
        symbol: nodeName(node, kind),
        startLine: node.startPosition.row + 1,
        text: node.text,
        mode: "tree-sitter",
      });
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push(child);
    }
  }
  return Object.freeze(candidates.sort((a, b) => a.startLine - b.startLine));
}

function nodeName(node: TreeSitterNode, kind: ClaudeContextAstChunkKind): string {
  const enriched = node as TreeSitterNode & {
    childForFieldName?: (name: string) => TreeSitterNode | null;
  };
  const named = enriched.childForFieldName?.("name");
  if (named?.text) return named.text;
  for (const child of node.children) {
    if (
      child.type === "identifier" ||
      child.type === "property_identifier" ||
      child.type === "type_identifier"
    ) {
      return child.text;
    }
  }
  return kind;
}

function fallbackCandidates(source: string): readonly CandidateChunk[] {
  const lines = source.split("\n");
  const starts: { readonly line: number; readonly kind: ClaudeContextAstChunkKind; readonly symbol: string }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    for (const rule of FALLBACK_RULES) {
      const match = line.match(rule.pattern);
      if (!match) continue;
      starts.push({
        line: index + 1,
        kind: rule.kind,
        symbol: rule.symbolGroup === 0 ? rule.kind : (match[rule.symbolGroup] ?? rule.kind),
      });
      break;
    }
  }
  if (starts.length === 0) {
    return Object.freeze([
      {
        kind: "module",
        symbol: "module",
        startLine: 1,
        text: source,
        mode: "lexical-fallback",
      },
    ]);
  }
  return Object.freeze(
    starts.map((start, index) => {
      const nextStart = starts[index + 1]?.line ?? lines.length + 1;
      return {
        kind: start.kind,
        symbol: start.symbol,
        startLine: start.line,
        text: lines.slice(start.line - 1, nextStart - 1).join("\n"),
        mode: "lexical-fallback" as const,
      };
    }),
  );
}

function buildChunks(
  path: string,
  language: string,
  candidates: readonly CandidateChunk[],
  source: string,
  limits: {
    readonly maxChunkLines: number;
    readonly maxChunkChars: number;
    readonly overlapLines: number;
    readonly minChunkChars: number;
  },
): readonly ClaudeContextAstChunk[] {
  const selected = candidates.length > 0 ? candidates : fallbackCandidates(source);
  const chunks = selected.flatMap((candidate) => splitCandidate(path, language, candidate, limits));
  return Object.freeze(chunks.filter((chunk) => chunk.text.trim().length >= limits.minChunkChars));
}

function splitCandidate(
  path: string,
  language: string,
  candidate: CandidateChunk,
  limits: {
    readonly maxChunkLines: number;
    readonly maxChunkChars: number;
    readonly overlapLines: number;
  },
): readonly ClaudeContextAstChunk[] {
  const lines = candidate.text.split("\n");
  const maxLines = Math.max(1, Math.floor(limits.maxChunkLines));
  const overlap = Math.max(0, Math.min(Math.floor(limits.overlapLines), maxLines - 1));
  const chunks: ClaudeContextAstChunk[] = [];
  let start = 0;
  let part = 0;

  while (start < lines.length) {
    let end = Math.min(lines.length, start + maxLines);
    let text = lines.slice(start, end).join("\n");
    while (text.length > limits.maxChunkChars && end > start + 1) {
      end--;
      text = lines.slice(start, end).join("\n");
    }
    const startLine = candidate.startLine + start;
    const endLine = candidate.startLine + end - 1;
    const symbol = part === 0 ? candidate.symbol : `${candidate.symbol}#${part + 1}`;
    chunks.push(freezeChunk(path, language, candidate, symbol, startLine, endLine, text));
    if (end >= lines.length) break;
    start = Math.max(end - overlap, start + 1);
    part++;
  }

  return Object.freeze(chunks);
}

async function embedChunks(
  chunks: readonly ClaudeContextAstChunk[],
  embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>,
): Promise<readonly ClaudeContextAstChunk[]> {
  const embeddings = await embed(chunks.map((chunk) => chunk.text));
  if (embeddings.length !== chunks.length) {
    throw new Error(`Embedding count mismatch: expected ${chunks.length}, got ${embeddings.length}`);
  }
  return Object.freeze(
    chunks.map((chunk, index) => {
      const embedding = embeddings[index] ?? [];
      validateEmbedding(embedding, chunk.id);
      return Object.freeze({ ...chunk, embedding: Object.freeze([...embedding]) });
    }),
  );
}

async function storeChunkEmbeddings(
  chunks: readonly ClaudeContextAstChunk[],
  vectorStore: ClaudeContextAstVectorStore,
): Promise<number> {
  let stored = 0;
  for (const chunk of chunks) {
    if (!chunk.embedding) {
      throw new Error(`Chunk ${chunk.id} has no embedding to store.`);
    }
    await vectorStore.upsert(chunk.id, chunk.embedding);
    stored++;
  }
  return stored;
}

function validateEmbedding(embedding: readonly number[], id: string): void {
  if (embedding.length === 0) throw new Error(`Embedding for ${id} is empty.`);
  embedding.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      throw new Error(`Embedding for ${id} has non-finite value at index ${index}.`);
    }
  });
}

function freezeChunk(
  path: string,
  language: string,
  candidate: CandidateChunk,
  symbol: string,
  startLine: number,
  endLine: number,
  text: string,
): ClaudeContextAstChunk {
  return Object.freeze({
    id: chunkId(path, symbol, startLine, endLine, text),
    path,
    language,
    kind: candidate.kind,
    symbol,
    startLine,
    endLine,
    text,
    mode: candidate.mode,
  });
}

function chunkId(path: string, symbol: string, startLine: number, endLine: number, text: string): string {
  const digest = createHash("sha256")
    .update(path)
    .update("\0")
    .update(symbol)
    .update("\0")
    .update(String(startLine))
    .update(":")
    .update(String(endLine))
    .update("\0")
    .update(text)
    .digest("hex")
    .slice(0, 16);
  return `${path}:${startLine}-${endLine}:${digest}`;
}

function countEmbedded(chunks: readonly ClaudeContextAstChunk[]): number {
  return chunks.filter((chunk) => chunk.embedding !== undefined).length;
}

function freezeStats(
  path: string,
  language: string,
  mode: ClaudeContextAstMode,
  chunks: number,
  embedded: number,
  stored: number,
): ClaudeContextAstStats {
  return Object.freeze({ path, language, mode, chunks, embedded, stored });
}

/**
 * Folded file context — Roo-Code-inspired signature-only file injection.
 *
 * Round 9 — port of Roo-Code's `generateFoldedFileContext` pattern.
 * Long-running sessions accumulate file reads that bloat the context
 * window: a 5000-line module re-injected after `/compact` quickly
 * burns 30k+ tokens. Folded mode replaces the body with extracted
 * function/class/interface signatures so the model retains spatial
 * awareness ("this function exists at this path") without paying
 * for every line of body.
 *
 * **Why no tree-sitter**: the upstream Roo-Code uses tree-sitter
 * grammars per language, which adds a 4MB+ WASM dep + a per-language
 * load cost. WOTANN's daemon and TUI both run on dev laptops where
 * boot latency matters; a regex-based extractor covers TS/JS/Swift/
 * Rust/Python/Go signatures — the languages WOTANN's users actually
 * write — at 0 deps and microseconds per file. The trade-off is
 * brittleness on edge cases (e.g. multi-line generic constraints);
 * those degrade to "no signatures extracted" which is the same as
 * not folding the file — never worse than the unfolded baseline.
 *
 * **Char budget**: callers pass `maxCharsPerFile`. Default 2KB ≈ ~500
 * tokens per file. A 50-file fold then costs ~25k tokens vs the
 * 5000+ tokens-per-file unfolded baseline (50× saving on real
 * codebases). Strict limit; signatures past the budget are dropped.
 *
 * **Output shape**: each file rendered as a `<system-reminder>` block
 * (matches WOTANN's existing context-injection format) with
 * `path:line` headers per signature so the model can request the
 * full body if it needs more.
 */

import { extname } from "node:path";

// ── Types ──────────────────────────────────────────────────

export interface FoldedFileResult {
  /** Absolute or workspace-relative path of the original file. */
  readonly path: string;
  /** Extracted signature lines, one per declaration. */
  readonly signatures: readonly string[];
  /** Whether the signature list was truncated by the char budget. */
  readonly truncated: boolean;
  /** Total chars in the formatted output. */
  readonly chars: number;
}

export interface FoldOptions {
  /** Hard char budget per file. Default 2048 (~500 tokens). */
  readonly maxCharsPerFile?: number;
  /** Whether to include the line number prefix (default: true). */
  readonly includeLineNumbers?: boolean;
}

// ── Per-language signature regexes ─────────────────────────

interface LanguageRules {
  readonly extensions: readonly string[];
  readonly patterns: readonly RegExp[];
}

/**
 * Each pattern must match a single LINE (we run them line-by-line
 * with /m flag). Capturing groups are ignored — the matched line is
 * what gets emitted. Patterns are intentionally LOOSE: we'd rather
 * over-include a comment than skip a real signature, because the
 * model sees the full line and can ignore comments.
 */
const LANGUAGES: readonly LanguageRules[] = [
  {
    // TS / JS / TSX / JSX. Matches: function decls, class/interface
    // decls, type aliases, exported const arrows.
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"],
    patterns: [
      /^\s*(?:export\s+)?(?:async\s+)?function\s+\w+/,
      /^\s*(?:export\s+)?(?:abstract\s+)?class\s+\w+/,
      /^\s*(?:export\s+)?interface\s+\w+/,
      /^\s*(?:export\s+)?type\s+\w+/,
      /^\s*(?:export\s+)?enum\s+\w+/,
      /^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*[:=]\s*(?:async\s+)?(?:\(.*\)|<.*>\s*\()/,
    ],
  },
  {
    // Swift. Matches func, class, struct, enum, protocol, actor.
    extensions: [".swift"],
    patterns: [
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+|open\s+)?(?:final\s+)?func\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+|open\s+)?(?:final\s+)?class\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+)?struct\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+)?enum\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+)?protocol\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+)?actor\s+\w+/,
      /^\s*(?:public\s+|private\s+|internal\s+|fileprivate\s+)?extension\s+\w+/,
    ],
  },
  {
    // Rust. Matches fn, struct, enum, trait, impl, mod.
    extensions: [".rs"],
    patterns: [
      /^\s*(?:pub\s+(?:\(.*?\)\s+)?)?(?:async\s+)?fn\s+\w+/,
      /^\s*(?:pub\s+(?:\(.*?\)\s+)?)?struct\s+\w+/,
      /^\s*(?:pub\s+(?:\(.*?\)\s+)?)?enum\s+\w+/,
      /^\s*(?:pub\s+(?:\(.*?\)\s+)?)?trait\s+\w+/,
      /^\s*impl\b/,
      /^\s*(?:pub\s+(?:\(.*?\)\s+)?)?mod\s+\w+/,
    ],
  },
  {
    // Python. Matches def, class.
    extensions: [".py"],
    patterns: [/^\s*(?:async\s+)?def\s+\w+/, /^\s*class\s+\w+/],
  },
  {
    // Go. Matches func, type.
    extensions: [".go"],
    patterns: [/^func\s+(?:\(\w+\s+\*?\w+\)\s+)?\w+/, /^type\s+\w+\s+(?:struct|interface)/],
  },
];

function rulesForExtension(ext: string): LanguageRules | null {
  const lower = ext.toLowerCase();
  for (const lang of LANGUAGES) {
    if (lang.extensions.includes(lower)) return lang;
  }
  return null;
}

// ── Core API ───────────────────────────────────────────────

/**
 * Extract signature lines from raw source. Pure — easy to unit test.
 * The returned list is NOT bounded; callers apply char/line budgets.
 */
export function extractSignatures(source: string, ext: string): readonly string[] {
  const rules = rulesForExtension(ext);
  if (!rules) return [];
  const lines = source.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    for (const pattern of rules.patterns) {
      if (pattern.test(line)) {
        out.push(`${(i + 1).toString().padStart(4, " ")}: ${line.trimEnd()}`);
        break; // matched on this line, move to next
      }
    }
  }
  return out;
}

/**
 * Fold a single file into a budget-bounded signature list.
 */
export function foldFile(
  path: string,
  source: string,
  options: FoldOptions = {},
): FoldedFileResult {
  const maxChars = options.maxCharsPerFile ?? 2048;
  const ext = extname(path);
  const allSigs = extractSignatures(source, ext);

  // Apply char budget. Truncation behaviour: collect signatures in
  // order until adding the next would push the total over budget;
  // record the truncation flag for the renderer.
  const signatures: string[] = [];
  let chars = 0;
  let truncated = false;
  for (const sig of allSigs) {
    const cost = sig.length + 1; // +1 for newline join
    if (chars + cost > maxChars) {
      truncated = true;
      break;
    }
    signatures.push(sig);
    chars += cost;
  }

  return { path, signatures, truncated, chars };
}

/**
 * Render a folded file as a `<system-reminder>` block consistent
 * with WOTANN's existing context-injection convention. Empty
 * signatures → empty string (caller can skip the file).
 */
export function renderFoldedFile(folded: FoldedFileResult): string {
  if (folded.signatures.length === 0) return "";
  const header = `<system-reminder>Folded file: ${folded.path} (${folded.signatures.length} signatures)`;
  const truncationNote = folded.truncated
    ? "\n[truncated by char budget — request the full file to see the rest]"
    : "";
  const body = folded.signatures.join("\n");
  return `${header}\n${body}${truncationNote}\n</system-reminder>`;
}

/**
 * Fold many files into a single concatenated context block. Total
 * size is bounded by `maxTotalChars` (default 50000 ≈ 12.5k tokens).
 * Files are processed in order; the first file to overflow is
 * truncated, subsequent files are skipped.
 */
export function foldFiles(
  files: ReadonlyArray<{ path: string; source: string }>,
  options: { readonly maxCharsPerFile?: number; readonly maxTotalChars?: number } = {},
): {
  readonly rendered: string;
  readonly results: readonly FoldedFileResult[];
  readonly skippedCount: number;
} {
  const maxTotal = options.maxTotalChars ?? 50000;
  // Build perFileOpts as an object literal so readonly-ness is preserved
  // (assigning to a readonly field after declaration is a TS error;
  // building once at construction is the canonical pattern).
  const perFileOpts: FoldOptions =
    options.maxCharsPerFile !== undefined ? { maxCharsPerFile: options.maxCharsPerFile } : {};
  const results: FoldedFileResult[] = [];
  const blocks: string[] = [];
  let total = 0;
  let skipped = 0;
  for (const file of files) {
    const folded = foldFile(file.path, file.source, perFileOpts);
    const rendered = renderFoldedFile(folded);
    if (rendered.length === 0) continue;
    if (total + rendered.length > maxTotal) {
      skipped = files.length - results.length;
      break;
    }
    results.push(folded);
    blocks.push(rendered);
    total += rendered.length + 1;
  }
  return {
    rendered: blocks.join("\n"),
    results,
    skippedCount: skipped,
  };
}

/**
 * Context budget estimator — predict token cost BEFORE assembly.
 *
 * Round 63 Lane D — closes the "context budget UX" gap. Before this
 * module, callers had to actually `assembleSystemPrompt(...)` to know
 * how many tokens it would cost. The TUI's pre-send token meter, the
 * cost-prediction CLI, and the iOS/Desktop "you're at 73% of context"
 * indicator all need a CHEAP way to estimate the cost of an upcoming
 * assembly without doing the full filesystem walk every keystroke.
 *
 * Approach:
 *   - Walk the same workspace-root entries that `engine.ts` walks
 *     (WOTANN.md / identity.md / soul.md / .cursorrules / per-subdir
 *     AGENTS.md), but stat-only — read `size` from `statSync`, not
 *     contents. That gives us byte counts without paying the read +
 *     parse cost.
 *   - Estimate token cost as `bytes / 4` (matches the existing
 *     `estimateTokens` heuristic in `inspector.ts`).
 *   - Sum into a `ContextBudgetEstimate` value object that callers
 *     can render as a meter or expose via RPC.
 *
 * QB#3 honest stub: token count is an ESTIMATE — final tokenization
 * depends on the model's tokenizer (GPT-2 BPE vs Claude's vs Gemini's).
 * The estimator clearly names its return type `estimatedTokens` so
 * callers don't conflate it with a real `tiktoken`-style count.
 *
 * QB#7 per-call state: pure function. Re-runs on every call. No cache;
 * the workspace might have changed between calls and we'd rather pay
 * a few stat() calls than serve stale data.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { isWorkspaceTrusted } from "../utils/trusted-workspaces.js";
import { tokenMultiplierForModel } from "./inspector.js";

// ── Types ──────────────────────────────────────────────────

export interface BudgetEstimateOptions {
  /** Absolute path of the workspace to walk. */
  readonly workspaceRoot: string;
  /**
   * If true, count files even when the workspace is not trusted. This
   * matches the legacy mode (`WOTANN_WORKSPACE_TRUST_OFF=1`) so the
   * estimator stays useful for users running with the gate off. The
   * default is to mirror the engine's gate: untrusted workspaces
   * estimate 0 bytes.
   */
  readonly ignoreTrustGate?: boolean;
  /**
   * Cap the estimate to a max-context budget so callers can render
   * "% of context" without dividing on every render. Default 200_000
   * tokens (roughly the smallest "modern" frontier ctx window). Pass
   * the active model's `maxContextTokens` for a precise meter.
   */
  readonly maxContextTokens?: number;
  /**
   * 2026-05-16 S0-2: the active model id. When set to an Opus 4.7
   * variant, the estimator scales the chars/4 baseline by 1.35x to
   * match Opus 4.7's new tokenizer (which uses ~35% more tokens than
   * Opus 4.6 for the same text). Omitting `model` preserves the
   * legacy estimate — the field is optional so existing callers do
   * not need to change shape.
   */
  readonly model?: string;
}

export interface FileBudgetEntry {
  readonly label: string;
  readonly bytes: number;
  readonly estimatedTokens: number;
}

export interface ContextBudgetEstimate {
  /** Whether the workspace is on the trusted-workspaces list. */
  readonly trusted: boolean;
  /** Sum of bytes that would be loaded into the cached prefix. */
  readonly totalBytes: number;
  /** Sum of estimated tokens (bytes / 4). */
  readonly estimatedTokens: number;
  /** Fraction of `maxContextTokens` consumed by static workspace files. */
  readonly contextFraction: number;
  /** One entry per workspace file (sorted by bytes, largest first). */
  readonly files: readonly FileBudgetEntry[];
  /** Workspace-relative .wotann/ counted entries (rules dir, etc). */
  readonly wotannEntries: readonly FileBudgetEntry[];
  /** When the estimate would push over a threshold, a hint string. */
  readonly hint?: string;
}

// ── Walk targets (mirrors engine.ts BOOTSTRAP / ROOT_*_FILES) ──

const ROOT_CASE_INSENSITIVE_FILES: readonly string[] = [
  "WOTANN.md",
  "identity.md",
  "soul.md",
  "AGENTS.md",
  "CLAUDE.md",
];

const ROOT_EXACT_FILES: readonly string[] = [".cursorrules", ".github/copilot-instructions.md"];

const WOTANN_BOOTSTRAP: readonly string[] = [
  "AGENTS.md",
  "TOOLS.md",
  "SOUL.md",
  "IDENTITY.md",
  "USER.md",
  "HEARTBEAT.md",
  "BOOTSTRAP.md",
  "MEMORY.md",
];

// Subdir scan denylist matches engine.ts so the estimate sees the
// same per-subdir AGENTS.md files the assembler will actually load.
const SUBDIR_DENYLIST: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  ".wotann",
  ".vscode",
  ".idea",
]);

const AGENTS_MD_LOWER = "agents.md";

// ── Estimator ─────────────────────────────────────────────

function safeStatBytes(path: string): number {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return 0;
    return stat.size;
  } catch {
    return 0;
  }
}

function entry(label: string, bytes: number, multiplier: number): FileBudgetEntry {
  // 2026-05-16 S0-2: apply the model-conditional multiplier so per-file
  // token counts in the TUI overlay match what the model will actually
  // see (Opus 4.7 = 1.35x).
  return { label, bytes, estimatedTokens: Math.ceil((bytes / 4) * multiplier) };
}

/**
 * Estimate the static prompt-budget cost of a workspace's bootstrap +
 * root instruction files. Returns 0-cost when the workspace is not
 * trusted (matching the engine's gate behaviour).
 */
export function estimateContextBudget(options: BudgetEstimateOptions): ContextBudgetEstimate {
  const trustResult = isWorkspaceTrusted(options.workspaceRoot);
  const trusted = trustResult.trusted;
  const maxTokens = options.maxContextTokens ?? 200_000;
  // 2026-05-16 S0-2: scale all per-file token counts by the model's
  // tokenizer multiplier (Opus 4.7 = 1.35x). Defaults to 1.0 when no
  // model is given so the legacy estimate is preserved exactly.
  const multiplier = tokenMultiplierForModel(options.model);

  const ignoreTrust = options.ignoreTrustGate === true;
  if (!trusted && !ignoreTrust) {
    return {
      trusted: false,
      totalBytes: 0,
      estimatedTokens: 0,
      contextFraction: 0,
      files: [],
      wotannEntries: [],
      hint: "Workspace not trusted — system prompt skips workspace files. Run `wotann trust .` to enable.",
    };
  }

  const files: FileBudgetEntry[] = [];
  const wotannEntries: FileBudgetEntry[] = [];

  // Workspace root files
  let rootEntries: readonly string[] = [];
  try {
    rootEntries = readdirSync(options.workspaceRoot);
  } catch {
    /* unreadable workspace — return empty estimate */
    return {
      trusted,
      totalBytes: 0,
      estimatedTokens: 0,
      contextFraction: 0,
      files: [],
      wotannEntries: [],
      hint: "Workspace path unreadable",
    };
  }

  const rootByLower = new Map<string, string>();
  for (const e of rootEntries) rootByLower.set(e.toLowerCase(), e);

  for (const canonical of ROOT_CASE_INSENSITIVE_FILES) {
    const actual = rootByLower.get(canonical.toLowerCase());
    if (!actual) continue;
    const bytes = safeStatBytes(join(options.workspaceRoot, actual));
    if (bytes > 0) files.push(entry(actual, bytes, multiplier));
  }
  for (const filename of ROOT_EXACT_FILES) {
    const fullPath = join(options.workspaceRoot, filename);
    if (!existsSync(fullPath)) continue;
    const bytes = safeStatBytes(fullPath);
    if (bytes > 0) files.push(entry(filename, bytes, multiplier));
  }

  // Per-subdir AGENTS.md scan
  const subdirs = rootEntries
    .filter((e) => !SUBDIR_DENYLIST.has(e) && !e.startsWith("."))
    .slice()
    .sort();
  for (const subdir of subdirs) {
    const subdirPath = join(options.workspaceRoot, subdir);
    let childEntries: readonly string[] = [];
    try {
      childEntries = readdirSync(subdirPath);
    } catch {
      continue;
    }
    const matched = childEntries.find((e) => e.toLowerCase() === AGENTS_MD_LOWER);
    if (!matched) continue;
    const bytes = safeStatBytes(join(subdirPath, matched));
    if (bytes > 0) files.push(entry(`${subdir}/${matched}`, bytes, multiplier));
  }

  // .wotann bootstrap
  const wotannDir = join(options.workspaceRoot, ".wotann");
  if (existsSync(wotannDir)) {
    for (const name of WOTANN_BOOTSTRAP) {
      const path = join(wotannDir, name);
      if (!existsSync(path)) continue;
      const bytes = safeStatBytes(path);
      if (bytes > 0) wotannEntries.push(entry(`.wotann/${name}`, bytes, multiplier));
    }
    // .wotann/rules/*.md
    const rulesDir = join(wotannDir, "rules");
    if (existsSync(rulesDir)) {
      let ruleNames: readonly string[] = [];
      try {
        ruleNames = readdirSync(rulesDir);
      } catch {
        ruleNames = [];
      }
      for (const r of ruleNames) {
        if (!r.endsWith(".md")) continue;
        const path = join(rulesDir, r);
        const bytes = safeStatBytes(path);
        if (bytes > 0) wotannEntries.push(entry(`.wotann/rules/${r}`, bytes, multiplier));
      }
    }
  }

  files.sort((a, b) => b.bytes - a.bytes);
  wotannEntries.sort((a, b) => b.bytes - a.bytes);

  const totalBytes =
    files.reduce((s, f) => s + f.bytes, 0) + wotannEntries.reduce((s, f) => s + f.bytes, 0);
  // 2026-05-16 S0-2: sum per-file `estimatedTokens` (already
  // multiplier-adjusted) instead of recomputing from bytes/4 — the
  // multiplier must apply to the aggregate, not just the per-file UI.
  const estimatedTokens =
    files.reduce((s, f) => s + f.estimatedTokens, 0) +
    wotannEntries.reduce((s, f) => s + f.estimatedTokens, 0);
  const contextFraction = maxTokens > 0 ? estimatedTokens / maxTokens : 0;

  let hint: string | undefined;
  if (contextFraction > 0.4) {
    hint = `Static prompt files use ${(contextFraction * 100).toFixed(1)}% of the ${maxTokens.toLocaleString()}-token budget — consider trimming AGENTS.md or .wotann/rules/`;
  } else if (contextFraction > 0.2) {
    hint = `Static prompt files use ${(contextFraction * 100).toFixed(1)}% of the ${maxTokens.toLocaleString()}-token budget`;
  }

  return {
    trusted,
    totalBytes,
    estimatedTokens,
    contextFraction,
    files,
    wotannEntries,
    hint,
  };
}

/**
 * Format a `ContextBudgetEstimate` as a one-line meter (for TUI / CLI).
 * Example output:
 *   ╭─ Static prompt: 2.3K tokens (1.2% of 200K) ──╮
 */
export function formatBudgetEstimateLine(
  estimate: ContextBudgetEstimate,
  maxContextTokens: number,
): string {
  const tokens = estimate.estimatedTokens;
  const pct = maxContextTokens > 0 ? (tokens / maxContextTokens) * 100 : 0;
  const tokensFmt = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : tokens.toString();
  const ctxFmt =
    maxContextTokens >= 1000
      ? `${(maxContextTokens / 1000).toFixed(0)}K`
      : maxContextTokens.toString();
  const trustNote = estimate.trusted ? "" : " [untrusted — files skipped]";
  return `Static prompt: ${tokensFmt} tokens (${pct.toFixed(1)}% of ${ctxFmt})${trustNote}`;
}

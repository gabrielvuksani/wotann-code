/**
 * MemoryContextBuilder — unified context-injection pack assembler.
 *
 * Round 63 Lane D — keep the memory assembly pipeline wired in one place.
 * Cross-audit reversal note: `folded-context` is not a phantom file; this
 * builder imports it directly and uses it for Space file signatures.
 * Before this module, `spaces` had CRUD but no caller assembled it with
 * block memory and folded context.
 * After: a single `buildMemoryContext(...)` call returns a bounded
 * `<memory_context>` block that combines all three layers in priority
 * order under one shared char budget. The runtime can now ask the
 * memory layer "give me everything I should inject right now" and get
 * one string back, rather than re-implementing assembly in three call
 * sites.
 *
 * Layer order (highest priority first):
 *   1. Core memory blocks (always-loaded persona/human/task/project)
 *      via `renderActiveBlocks()`. Letta-style.
 *   2. Folded source files for the current Space (when a Space is
 *      active). Cheap signature-only injection so the model knows
 *      what's *in* the workspace without burning 50k tokens on bodies.
 *   3. Recent memory hits (caller-supplied — usually from the active
 *      memory engine's pre-prompt recall). Stays out of the cached
 *      prefix so different turns get different recall.
 *
 * The output is a single XML-bracketed block consistent with WOTANN's
 * existing `<core_memory>` / `<system-reminder>` injection convention.
 *
 * QB#3 honest stub: when a layer is empty (no blocks, no Space, no
 * recall), the builder simply omits that section. An empty builder
 * call returns an empty string — never a fabricated block.
 *
 * QB#7 per-call state: builder is a pure function of its inputs. No
 * module-globals; no caching; deterministic.
 */

import { renderActiveBlocks } from "./block-memory.js";
import { foldFiles } from "./folded-context.js";
import type { Space } from "../context/spaces.js";

// ── Types ──────────────────────────────────────────────────

export interface MemoryHit {
  readonly id: string;
  readonly key: string;
  readonly value: string;
  readonly score?: number;
}

export interface SpaceFile {
  /** Path of the file (typically workspace-relative). */
  readonly path: string;
  /** Source contents — caller is responsible for fetching them. */
  readonly source: string;
}

export interface MemoryContextInputs {
  /** Active Space (curated bundle of source files + attachments). */
  readonly space?: Space;
  /**
   * Source contents for the Space's files. Caller fetches because the
   * builder must remain pure (no fs reads). When the space references
   * a file but `spaceFiles` doesn't include it, the file is silently
   * skipped (no fabrication).
   */
  readonly spaceFiles?: ReadonlyArray<SpaceFile>;
  /** Memory hits to inject (typically from active-memory pre-recall). */
  readonly memoryHits?: ReadonlyArray<MemoryHit>;
  /** Whether to include core memory blocks. Defaults to true. */
  readonly includeBlocks?: boolean;
  /**
   * Where this context will be injected. Default "system" produces the
   * historical `<memory_context>...</memory_context>` block for system-
   * prompt injection. "user-message" produces
   * `<wotann-user-memory>...</wotann-user-memory>` for USER-message-level
   * injection (Hermes Honcho-style cache-stable pattern — system prompt
   * stays identical across turns, dynamic memory rides on the user
   * message so prompt-cache hit-rate stays high).
   *
   * Stage 1: only the fence name changes; actual injection-site rewiring
   * is Stage 2 (out of scope here). Inner block content is byte-identical
   * across modes.
   */
  readonly injectionMode?: "system" | "user-message";
}

export interface MemoryContextBudget {
  /** Hard char budget for the whole context block. Default 32_000. */
  readonly maxTotalChars?: number;
  /** Per-folded-file char cap. Default 2048 (~500 tokens). */
  readonly maxCharsPerFoldedFile?: number;
  /** Char budget for the memory-hits section. Default 8_000. */
  readonly maxMemoryHitChars?: number;
}

export interface MemoryContextResult {
  /**
   * Rendered block, ready for prompt injection. Fence is
   * `<memory_context>` for `injectionMode: "system"` (default) and
   * `<wotann-user-memory>` for `injectionMode: "user-message"`.
   */
  readonly rendered: string;
  /** Total chars in the rendered block. */
  readonly chars: number;
  /** Estimated token cost (chars / 4 — same heuristic as inspector). */
  readonly estimatedTokens: number;
  /** Layers that contributed at least one byte. */
  readonly layers: readonly ("blocks" | "folded" | "hits")[];
  /** Whether any layer was truncated by its budget. */
  readonly truncated: boolean;
  /** When a Space was supplied: how many of its sources were folded. */
  readonly foldedFiles: number;
  /** When a Space was supplied: how many sources were skipped (no source). */
  readonly skippedFiles: number;
}

// ── Defaults ───────────────────────────────────────────────

const DEFAULT_MAX_TOTAL = 32_000;
const DEFAULT_PER_FOLDED = 2_048;
const DEFAULT_HIT_BUDGET = 8_000;

// ── Builder ───────────────────────────────────────────────

/**
 * Build a single bounded context-injection block from the available
 * memory layers. Pure — same inputs always produce the same output.
 *
 * Returns an empty rendered string when no layer contributes anything
 * — the caller can `if (result.rendered) ...` to skip injection
 * entirely on cold turns.
 */
export function buildMemoryContext(
  inputs: MemoryContextInputs,
  budget: MemoryContextBudget = {},
): MemoryContextResult {
  const maxTotal = budget.maxTotalChars ?? DEFAULT_MAX_TOTAL;
  const maxPerFolded = budget.maxCharsPerFoldedFile ?? DEFAULT_PER_FOLDED;
  const maxHitChars = budget.maxMemoryHitChars ?? DEFAULT_HIT_BUDGET;
  const includeBlocks = inputs.includeBlocks !== false;

  const sections: string[] = [];
  const layers: ("blocks" | "folded" | "hits")[] = [];
  let truncated = false;
  let totalChars = 0;
  let foldedFiles = 0;
  let skippedFiles = 0;

  // ── Layer 1: core memory blocks (always-loaded persona/etc) ──
  if (includeBlocks) {
    let blocksXml = "";
    try {
      blocksXml = renderActiveBlocks();
    } catch {
      /* honest refusal: blocks layer must never break the builder */
    }
    if (blocksXml.length > 0 && totalChars + blocksXml.length <= maxTotal) {
      sections.push(blocksXml);
      totalChars += blocksXml.length;
      layers.push("blocks");
    } else if (blocksXml.length > 0) {
      truncated = true;
    }
  }

  // ── Layer 2: folded source files for the active Space ──
  // Note: we enter this branch even with an empty `spaceFiles` array so a
  // Space whose curator listed sources but the caller forgot to fetch
  // contents still increments `skippedFiles` honestly (QB#3) rather than
  // silently returning 0.
  if (inputs.space && inputs.space.sources.length > 0) {
    const sourceMap = new Map<string, string>();
    for (const f of inputs.spaceFiles ?? []) {
      sourceMap.set(f.path, f.source);
    }

    // Match space.sources order so the rendered output is deterministic
    // and the most-relevant file (whatever the curator put first) wins
    // the budget.
    const filesToFold: SpaceFile[] = [];
    for (const path of inputs.space.sources) {
      const source = sourceMap.get(path);
      if (source !== undefined) {
        filesToFold.push({ path, source });
      } else {
        skippedFiles += 1;
      }
    }

    if (filesToFold.length > 0) {
      const remaining = Math.max(0, maxTotal - totalChars);
      // Reserve some headroom for the hits layer (when present) so we
      // don't burn the entire budget on signatures.
      const reserveForHits =
        inputs.memoryHits && inputs.memoryHits.length > 0
          ? Math.min(maxHitChars + 256, Math.floor(remaining / 3))
          : 0;
      const foldedBudget = Math.max(512, remaining - reserveForHits);

      const folded = foldFiles(filesToFold, {
        maxCharsPerFile: maxPerFolded,
        maxTotalChars: foldedBudget,
      });

      if (folded.rendered.length > 0) {
        const wrapped = `<space name="${escapeXml(inputs.space.name)}" sources="${inputs.space.sources.length}" rendered="${folded.results.length}">\n${folded.rendered}\n</space>`;
        if (totalChars + wrapped.length <= maxTotal) {
          sections.push(wrapped);
          totalChars += wrapped.length;
          layers.push("folded");
          foldedFiles = folded.results.length;
        } else {
          truncated = true;
        }
        if (folded.skippedCount > 0) truncated = true;
      }
    }
  }

  // ── Layer 3: memory hits from active recall ──
  if (inputs.memoryHits && inputs.memoryHits.length > 0) {
    const remaining = Math.max(0, Math.min(maxHitChars, maxTotal - totalChars));
    if (remaining > 0) {
      const rendered = renderMemoryHits(inputs.memoryHits, remaining);
      if (rendered.text.length > 0) {
        sections.push(rendered.text);
        totalChars += rendered.text.length;
        layers.push("hits");
        truncated = truncated || rendered.truncated;
      } else if (rendered.truncated) {
        truncated = true;
      }
    } else {
      truncated = true;
    }
  }

  if (sections.length === 0) {
    // Preserve `truncated` even on empty output — when the only layer
    // that tried (e.g. memory hits) got squeezed to nothing by the
    // budget, the caller still wants the truncation signal so they can
    // surface it in the UI rather than think recall ran cleanly.
    return {
      rendered: "",
      chars: 0,
      estimatedTokens: 0,
      layers: [],
      truncated,
      foldedFiles,
      skippedFiles,
    };
  }

  const inner = sections.join("\n\n");
  const fence = inputs.injectionMode === "user-message" ? "wotann-user-memory" : "memory_context";
  const rendered = `<${fence}>\n${inner}\n</${fence}>`;
  return {
    rendered,
    chars: rendered.length,
    estimatedTokens: Math.ceil(rendered.length / 4),
    layers,
    truncated,
    foldedFiles,
    skippedFiles,
  };
}

// ── Memory-hit rendering ───────────────────────────────────

interface HitRenderResult {
  readonly text: string;
  readonly truncated: boolean;
}

function renderMemoryHits(hits: ReadonlyArray<MemoryHit>, budget: number): HitRenderResult {
  if (hits.length === 0 || budget <= 0) return { text: "", truncated: false };
  const lines: string[] = ["<recent_memory>"];
  let used = lines[0]!.length + 1; // include final newline + closing tag
  let truncated = false;
  for (const hit of hits) {
    const score = hit.score !== undefined ? ` score="${hit.score.toFixed(3)}"` : "";
    const safeKey = escapeXml(hit.key.slice(0, 200));
    const safeValue = escapeXml(hit.value.slice(0, 1_500));
    const block = `  <hit id="${escapeXml(hit.id)}"${score}>\n    <key>${safeKey}</key>\n    <value>${safeValue}</value>\n  </hit>`;
    const cost = block.length + 1;
    if (used + cost + "</recent_memory>".length > budget) {
      truncated = true;
      break;
    }
    lines.push(block);
    used += cost;
  }
  if (lines.length === 1) {
    // No hit fit — return empty rather than an empty <recent_memory/> block.
    return { text: "", truncated: true };
  }
  lines.push("</recent_memory>");
  return { text: lines.join("\n"), truncated };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ── Convenience: render a Space without the rest of the pipeline ──

/**
 * Render a Space as a folded-signature context block. Useful when a
 * caller only wants the Space layer — e.g. the planner agent that
 * already has its own memory recall.
 *
 * Pure. Returns "" when the Space has no fileable sources.
 */
export function renderSpaceAsContext(
  space: Space,
  files: ReadonlyArray<SpaceFile>,
  options: { readonly maxCharsPerFile?: number; readonly maxTotalChars?: number } = {},
): { readonly rendered: string; readonly foldedFiles: number; readonly skippedFiles: number } {
  if (space.sources.length === 0 || files.length === 0) {
    return { rendered: "", foldedFiles: 0, skippedFiles: 0 };
  }

  const sourceMap = new Map<string, string>();
  for (const f of files) sourceMap.set(f.path, f.source);

  const ordered: SpaceFile[] = [];
  let skipped = 0;
  for (const path of space.sources) {
    const source = sourceMap.get(path);
    if (source !== undefined) {
      ordered.push({ path, source });
    } else {
      skipped += 1;
    }
  }

  if (ordered.length === 0) {
    return { rendered: "", foldedFiles: 0, skippedFiles: skipped };
  }

  const folded = foldFiles(ordered, options);
  if (folded.rendered.length === 0) {
    return { rendered: "", foldedFiles: 0, skippedFiles: skipped };
  }

  const wrapped = `<space name="${escapeXml(space.name)}" sources="${space.sources.length}" rendered="${folded.results.length}">\n${folded.rendered}\n</space>`;
  return {
    rendered: wrapped,
    foldedFiles: folded.results.length,
    skippedFiles: skipped + folded.skippedCount,
  };
}

/**
 * Tool Result Summarizer middleware — compresses oversize tool outputs
 * before they re-enter the active model's context, ONLY when the active
 * model is small/tiny tier.
 *
 * Why this exists
 * ───────────────
 * When `Bash` returns 50KB of build output and the active model has an
 * 8K context window, the result drowns the conversation — a 4B model
 * never recovers because the offending payload sits in every subsequent
 * turn's history. The existing `OutputTruncation` layer (order 6.5)
 * caps a SINGLE outsize tool result for every model, but it's tuned for
 * the large-model default (8000-char ceiling, head+tail line slicing)
 * and runs unconditionally. Small models need:
 *
 *   - A tighter threshold (4 KB by default — below `tier.small`'s
 *     `toolOutputCharLimit` of 8 KB so the summarizer fires BEFORE
 *     truncation kicks in for the small tier).
 *   - A SMALLER summary target (~1.5 KB) — preserves head + tail bytes
 *     exactly so callers can still inspect prompts / first-line errors
 *     and final exit text, while the interior is collapsed to a marker
 *     + the most-load-bearing lines (errors, fails, fatals).
 *   - A passthrough for medium/large models so today's transcripts on
 *     claude-opus-4-7 / qwen-32b are unchanged.
 *
 * Strategy — pure structural summarization (no LLM, no I/O)
 * ─────────────────────────────────────────────────────────
 * Deterministic and side-effect-free:
 *
 *   1. Resolve the active model id via `opts.activeModelResolver`. If
 *      missing or empty → passthrough (QB#6 honest fallback — never
 *      guess on a missing resolver).
 *   2. Classify the model tier. If not in `activeTiers` (default
 *      `["tiny","small"]`) → passthrough.
 *   3. If `result.toolName` is in `preserveTools` (default `{Read}`) →
 *      passthrough regardless of size. Read tool results are typically
 *      structured file contents the model needs verbatim.
 *   4. If `result.content.length < summarizeAbove` → passthrough.
 *   5. Otherwise: emit
 *        <verbatim head, keepHead chars>
 *        ... [SUMMARIZED: N lines, M chars, tool=<name>] ...
 *        <highlights: stderr / error / fail / fatal lines, capped at 10>
 *        <verbatim tail, keepTail chars>
 *
 * The marker line is canonical and always present so downstream
 * tooling (transcript replay, telemetry) can detect that summarization
 * occurred.
 *
 * Layer placement
 * ───────────────
 * After `OutputTruncation` (order 6.5) but BEFORE `verifier` (26.5) so
 * the verifier sees the COMPACTED output (not the raw 50KB blob). This
 * also stacks correctly with `summarizationMiddleware` (order 7) which
 * is concerned with PROMPT-level summarization (recent history),
 * orthogonal to per-tool-result compaction handled here.
 *
 * Quality bars
 *   - QB#1 immutability: returns a NEW `AgentResult` on summarization,
 *     NEVER mutates the input. Untouched results pass through
 *     reference-equal.
 *   - QB#6 honest fallback: no resolver / unknown tier / tool name in
 *     `preserveTools` → passthrough; never guesses.
 *   - QB#7 per-call state: every invocation reads the model id fresh,
 *     no module-level cache, no per-session counter — the layer is a
 *     pure closure over `config`.
 */

import { classifyModelSize, type ModelSizeTier } from "../providers/model-size-classifier.js";
import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";

// ── Types ─────────────────────────────────────────────────────────────────

export interface SummarizerConfig {
  /** Tiers that trigger summarization. Default: ["tiny","small"]. */
  readonly activeTiers: ReadonlySet<ModelSizeTier>;
  /** Above this char count, summarize. Default: 4000. */
  readonly summarizeAbove: number;
  /**
   * Target summary char count. Used purely for the marker — the actual
   * length depends on highlights + head + tail. Default: 1500.
   */
  readonly summaryTarget: number;
  /** Keep first N chars (head) verbatim. Default: 400. */
  readonly keepHead: number;
  /** Keep last N chars (tail) verbatim. Default: 400. */
  readonly keepTail: number;
  /** Never summarize tool names in this set (e.g., "Read"). */
  readonly preserveTools: ReadonlySet<string>;
  /**
   * Cap on highlights extracted from the interior. Default: 10.
   * These are lines matching `/error|FAIL|warning|✗|fatal|Caused by/i`.
   */
  readonly maxHighlights: number;
}

const DEFAULT_CONFIG: SummarizerConfig = Object.freeze({
  activeTiers: new Set<ModelSizeTier>(["tiny", "small"]),
  summarizeAbove: 4000,
  summaryTarget: 1500,
  keepHead: 400,
  keepTail: 400,
  preserveTools: new Set<string>(["Read"]),
  maxHighlights: 10,
});

// ── Highlight extraction ──────────────────────────────────────────────────

/**
 * Pattern that flags load-bearing interior lines: errors, failures,
 * warnings, stderr-style markers, and stack-trace causes. Case-insensitive.
 * Kept narrow to avoid pulling routine log noise.
 */
const HIGHLIGHT_PATTERN = /error|FAIL|warning|✗|fatal|Caused by/i;

/**
 * Extract up to `maxHighlights` interior lines that match the highlight
 * pattern. Pure function — does not mutate its input.
 */
function extractHighlights(interior: string, maxHighlights: number): readonly string[] {
  if (maxHighlights <= 0 || interior.length === 0) return [];
  const out: string[] = [];
  const lines = interior.split("\n");
  for (const line of lines) {
    if (HIGHLIGHT_PATTERN.test(line)) {
      out.push(line);
      if (out.length >= maxHighlights) break;
    }
  }
  return out;
}

// ── Summarization core ────────────────────────────────────────────────────

/**
 * Build the summarized payload. Pure / deterministic / no I/O.
 *
 * Layout:
 *   <verbatim head, keepHead chars>
 *   ... [SUMMARIZED: N lines, M chars, tool=<name>] ...
 *   <highlights, joined by "\n">
 *   <verbatim tail, keepTail chars>
 *
 * Blank lines separate the head, marker, highlights, and tail blocks
 * so downstream renderers / TUIs can read the structure visually.
 */
export function buildSummary(content: string, toolName: string, config: SummarizerConfig): string {
  const head = content.slice(0, config.keepHead);
  // Guard against keepHead + keepTail exceeding total length (caller
  // shouldn't hit this since summarizeAbove >> keepHead+keepTail, but
  // honest fallback — slice the smaller tail in that case).
  const tailStart = Math.max(config.keepHead, content.length - config.keepTail);
  const tail = content.slice(tailStart);
  const interior = content.slice(config.keepHead, tailStart);

  const interiorLineCount = interior.length === 0 ? 0 : interior.split("\n").length;
  const interiorCharCount = interior.length;

  const highlights = extractHighlights(interior, config.maxHighlights);
  const marker = `... [SUMMARIZED: ${interiorLineCount} lines, ${interiorCharCount} chars, tool=${toolName}] ...`;

  const parts: string[] = [head, marker];
  if (highlights.length > 0) {
    parts.push(highlights.join("\n"));
  }
  parts.push(tail);
  return parts.join("\n");
}

// ── Middleware factory ────────────────────────────────────────────────────

/**
 * Build a tool-result-summarizer middleware. Pure deterministic
 * compaction — no LLM call, no disk I/O, no network.
 *
 * `opts.activeModelResolver` (optional): the runtime is expected to
 * thread the active model id through here so the layer can decide
 * whether to fire. When omitted, the middleware ALWAYS passes through
 * (QB#6 — never guess on a missing resolver).
 */
export function createToolResultSummarizerMiddleware(
  config?: Partial<SummarizerConfig>,
  opts?: {
    readonly activeModelResolver?: (
      ctx: MiddlewareContext,
      result: AgentResult,
    ) => string | undefined;
  },
): Middleware {
  // Build the effective config by spreading defaults and applying
  // overrides. The `activeTiers` / `preserveTools` overrides REPLACE the
  // defaults (rather than merge) so callers have full control over which
  // tiers / tools the layer fires for.
  const effective: SummarizerConfig = {
    activeTiers: config?.activeTiers ?? DEFAULT_CONFIG.activeTiers,
    summarizeAbove: config?.summarizeAbove ?? DEFAULT_CONFIG.summarizeAbove,
    summaryTarget: config?.summaryTarget ?? DEFAULT_CONFIG.summaryTarget,
    keepHead: config?.keepHead ?? DEFAULT_CONFIG.keepHead,
    keepTail: config?.keepTail ?? DEFAULT_CONFIG.keepTail,
    preserveTools: config?.preserveTools ?? DEFAULT_CONFIG.preserveTools,
    maxHighlights: config?.maxHighlights ?? DEFAULT_CONFIG.maxHighlights,
  };
  const resolveModel = opts?.activeModelResolver;

  return {
    name: "tool-result-summarizer",
    // Order 6.6: AFTER OutputTruncation (6.5), BEFORE
    // summarizationMiddleware (7) so the summarized result is what every
    // subsequent layer (memory, autonomy, verifier) sees.
    order: 6.6,

    after(ctx: MiddlewareContext, result: AgentResult): AgentResult {
      // QB#6 honest fallback: no resolver → can't decide → passthrough.
      if (resolveModel === undefined) return result;

      // Structural guards. Each one falls through reference-equal.
      if (typeof result.content !== "string" || result.content.length === 0) return result;
      if (result.content.length < effective.summarizeAbove) return result;

      const toolName = result.toolName;
      if (typeof toolName === "string" && effective.preserveTools.has(toolName)) {
        return result;
      }

      const modelId = resolveModel(ctx, result);
      if (modelId === undefined || modelId.length === 0) return result;

      const { tier } = classifyModelSize(modelId);
      if (!effective.activeTiers.has(tier)) return result;

      // Fire. Use the recovered tool name or a stable placeholder so the
      // marker always identifies its source.
      const name = typeof toolName === "string" && toolName.length > 0 ? toolName : "unknown";
      const summarized = buildSummary(result.content, name, effective);

      // QB#1 immutability — return a new result; never mutate the input.
      const traceNote = `[ToolResultSummarizer] Summarized ${result.content.length} chars from ${name} for ${tier}-tier model (${modelId})`;
      return {
        ...result,
        content: summarized,
        followUp: result.followUp ? `${result.followUp}\n\n${traceNote}` : traceNote,
      };
    },
  };
}

// Expose internals for testing / observability.
export const __test__ = Object.freeze({
  DEFAULT_CONFIG,
  HIGHLIGHT_PATTERN,
  extractHighlights,
});

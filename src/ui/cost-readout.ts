/**
 * cost-readout — compact live-cost banner (crush v0.65 hypercredit pattern).
 *
 * Background: charmbracelet/crush v0.65 added a "hypercredit readout" to the
 * top header that shows session cost + model + token totals + elapsed time
 * in a single small-type line. WOTANN's HUD/statusline needs the same
 * compaction so the cost meter doesn't dominate the chrome.
 *
 * Design:
 *   - Pure function. No clocks, no I/O. Caller passes `now` (or omits and
 *     the function uses Date.now once for elapsed math).
 *   - Number formatting is ASCII-only: TUI surfaces routinely strip non-ASCII
 *     before render to dodge bidi-injection class bugs.
 *   - Returns a single line so the caller can drop it into any width-aware
 *     row layout (Ink Box, raven cell, native iOS HUD).
 *
 * Output shape:
 *   "$0.024 · sonnet · 12K in / 4K out · 3m elapsed"
 *
 * Ported from: charmbracelet/crush commits ce314b8 + d5b5a9e (header+small-type).
 */

// ── Public types ─────────────────────────────────────────

export interface CostReadoutInput {
  /** Total session cost in USD. */
  readonly totalUsd: number;
  /** Model id, e.g. "claude-4.7-sonnet". May include vendor prefix. */
  readonly model: string;
  /** Cumulative input tokens. */
  readonly inputTokens: number;
  /** Cumulative output tokens. */
  readonly outputTokens: number;
  /** Session start, ms since epoch. */
  readonly sessionStart: number;
  /** Optional fixed "now" for deterministic tests. */
  readonly now?: number;
}

export const COST_READOUT_SEPARATOR = " · " as const;

// ── Pure helpers ────────────────────────────────────────

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return "$0.000";
  // Sub-cent: 3 decimals to keep the meter useful at $0.001 granularity.
  // Above $1: 2 decimals — full pennies are the UX unit at that scale.
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toFixed(3)}`;
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return `${Math.floor(n)}`;
  if (n < 1_000_000) {
    const k = n / 1000;
    return k >= 100 ? `${Math.round(k)}K` : `${k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  const m = n / 1_000_000;
  return m >= 100 ? `${Math.round(m)}M` : `${m.toFixed(1).replace(/\.0$/, "")}M`;
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h${minutes}m`;
}

/**
 * Strip vendor prefix so "anthropic/claude-4.7-sonnet" reads as "sonnet".
 * Falls through cleanly for non-prefixed ids and unknown families.
 */
function compactModelLabel(model: string): string {
  if (typeof model !== "string" || model.length === 0) return "model";
  const slash = model.lastIndexOf("/");
  let tail = slash >= 0 ? model.slice(slash + 1) : model;
  const claudeMatch = /(?:^|-)?(opus|sonnet|haiku)(?:-\d.*)?$/i.exec(tail);
  if (claudeMatch && claudeMatch[1]) return claudeMatch[1].toLowerCase();
  tail = tail.replace(/-\d{4}-\d{2}-\d{2}.*$/u, "");
  return tail;
}

// ── Public API ──────────────────────────────────────────

/**
 * Render a single-line, ASCII-only cost banner suitable for HUD/statusline.
 *
 * Pure: same `input` produces identical output. When `now` is omitted, the
 * function reads `Date.now()` exactly once to compute elapsed time — callers
 * who care about determinism should pass `now`.
 */
export function formatCostReadout(input: CostReadoutInput): string {
  const now = typeof input.now === "number" ? input.now : Date.now();
  const elapsed = Math.max(0, now - input.sessionStart);

  const parts = [
    formatUsd(input.totalUsd),
    compactModelLabel(input.model),
    `${formatTokens(input.inputTokens)} in / ${formatTokens(input.outputTokens)} out`,
    `${formatElapsed(elapsed)} elapsed`,
  ];
  return parts.join(COST_READOUT_SEPARATOR);
}

// Exported for testing the formatting primitives without the full readout.
export const __internals = Object.freeze({
  formatUsd,
  formatTokens,
  formatElapsed,
  compactModelLabel,
});

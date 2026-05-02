/**
 * Statusline HUD — pure renderer for the CLI / TUI status line.
 *
 * Inspired by the claude-hud port (jarrodwatts/claude-hud) which exposes
 * a single-line status display: mode, model, context %, cost. Other
 * implementations (Cursor, Cline statuslines) follow the same pattern.
 *
 * This module ships the LOGIC ONLY. UI binding is the caller's job —
 * the interactive REPL, `wotann status`, and external `claude-hud`-style
 * scripts can all consume the same string.
 *
 * Contract:
 *   - `renderStatusline(input)` returns a single-line string.
 *   - Pure: same input → same output. No I/O, no globals, no terminal
 *     width detection (caller decides truncation).
 *   - `renderStatuslineParts(input)` returns the same data as an
 *     ordered array of segments, so callers that want to render with
 *     ANSI colors can wrap each segment in their own escape codes.
 *
 * Why a function (not a class)?
 *   The file-organization rules require many small files and immutable
 *   data; rendering a status string is a pure transformation, so a
 *   class would be ceremony. The TUI keybindings module ships the same
 *   way — pure helpers re-used across surfaces.
 */

// ── Public types ─────────────────────────────────────────

/**
 * Execution mode shown in the status line. Mirrors the modes broadcast
 * by `wotann:execution-mode` events on the Desktop side, plus a few
 * aliases the TUI can use directly.
 */
export type StatuslineMode =
  | "interactive"
  | "autopilot"
  | "dry-run"
  | "review"
  | "audit"
  | "plan"
  | "act";

export interface StatuslineInput {
  /** Active mode label — drives the leading badge. */
  readonly mode: StatuslineMode | string;
  /** Provider/model id. Empty → renders "no model". */
  readonly model: string;
  /** Tokens used in the active context window. */
  readonly contextUsed: number;
  /** Total tokens available. ≤0 → percent omitted. */
  readonly contextTotal: number;
  /** Session cost in USD. <0 → cost segment omitted. */
  readonly cost: number;
  /**
   * Optional separator string between segments.
   * Defaults to " │ " (Unicode box-drawing) which matches the existing
   * UI tokens. Pass " | " for ASCII-only terminals.
   */
  readonly separator?: string;
  /**
   * Optional provider id rendered as a parenthetical hint when present.
   * Most callers pack provider into `model` already; this lets surfaces
   * that track them separately keep the formatting consistent.
   */
  readonly provider?: string;
}

export interface StatuslineSegment {
  readonly key: "mode" | "model" | "context" | "cost";
  readonly text: string;
  /** Severity hint — callers can map to color escapes. */
  readonly severity: "ok" | "warn" | "critical";
}

// ── Helpers ──────────────────────────────────────────────

const DEFAULT_SEPARATOR = " │ ";
const WARN_PERCENT = 70;
const CRITICAL_PERCENT = 88;

/** Format a USD cost with sensible precision for a one-line readout. */
function formatCost(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value === 0) return "$0.00";
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(4)}`;
}

/** Compute % used as an integer 0..100, clamped. */
function percentUsed(used: number, total: number): number {
  if (total <= 0) return 0;
  const raw = Math.round((used / total) * 100);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, raw));
}

/** Thousands-separator formatting that doesn't depend on locale. */
function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Truncate to a max length without breaking the trailing punctuation. */
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return "…";
  return `${value.slice(0, max - 1)}…`;
}

// ── Public API ───────────────────────────────────────────

/**
 * Build the ordered segment list. Callers that want ANSI colors can
 * walk this list and apply escape codes per-key. The default
 * `renderStatusline` joins segment text with the separator.
 */
export function renderStatuslineParts(input: StatuslineInput): readonly StatuslineSegment[] {
  const modeRaw = (input.mode ?? "").toString().trim();
  const modeLabel = modeRaw === "" ? "ready" : modeRaw;

  const modelRaw = (input.model ?? "").toString().trim();
  const providerRaw = (input.provider ?? "").toString().trim();
  const modelText =
    modelRaw === ""
      ? "no model"
      : providerRaw === ""
        ? truncate(modelRaw, 32)
        : `${truncate(modelRaw, 24)} (${truncate(providerRaw, 16)})`;

  const total = Math.max(0, Math.floor(input.contextTotal ?? 0));
  const used = Math.max(0, Math.floor(input.contextUsed ?? 0));
  const pct = percentUsed(used, total);
  const ctxSeverity: StatuslineSegment["severity"] =
    pct >= CRITICAL_PERCENT ? "critical" : pct >= WARN_PERCENT ? "warn" : "ok";
  const ctxText =
    total <= 0
      ? `ctx ${formatTokens(used)}`
      : `ctx ${pct}% (${formatTokens(used)}/${formatTokens(total)})`;

  const segments: StatuslineSegment[] = [
    { key: "mode", text: `[${modeLabel}]`, severity: "ok" },
    { key: "model", text: modelText, severity: "ok" },
    { key: "context", text: ctxText, severity: ctxSeverity },
  ];

  if (typeof input.cost === "number" && input.cost >= 0) {
    segments.push({ key: "cost", text: formatCost(input.cost), severity: "ok" });
  }

  return segments;
}

/**
 * Render the statusline as a single string suitable for direct
 * terminal display. Plain text only — no ANSI escapes, so callers
 * that want color should walk `renderStatuslineParts` instead.
 */
export function renderStatusline(input: StatuslineInput): string {
  const sep = input.separator ?? DEFAULT_SEPARATOR;
  return renderStatuslineParts(input)
    .map((s) => s.text)
    .join(sep);
}

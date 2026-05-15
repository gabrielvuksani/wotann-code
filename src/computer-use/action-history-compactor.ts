/**
 * action-history-compactor — structured compression of long action
 * histories for computer-use agents, so the model context never blows
 * past its window on multi-turn desktop tasks.
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  ByteDance UI-TARS-desktop — keeps the LAST N screenshots verbatim
 *    and folds older steps into a structured textual summary
 *    (action verb + target + outcome) before re-sending to the model:
 *    https://github.com/bytedance/UI-TARS-desktop
 *  GenericAgent `compress_history_tags` (research/GenericAgent/
 *    llmcore.py:33-65) — same pattern, XML-tag flavored:
 *    `<step idx="N" action="..." target="..." status="..."/>`
 *  Anthropic Computer Use guidance — "Keep a log of all actions for
 *    troubleshooting", but also "manage context aggressively":
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *
 * The WOTANN twist: a single pure function with three output formats so
 * the caller can pick the encoding that costs the fewest tokens against
 * the active provider. Outcome flag is ALWAYS surfaced explicitly so
 * the model can re-attempt failed paths from its own history — the very
 * affordance that drives UI-TARS' replan loop.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every result + nested array is `Object.freeze`d
 *   - QB#5 no Date.now / no random: pure function, same input → same
 *     output every time
 *   - QB#7 stateless: no module-level mutation, options arg passed
 *   - QB#11 sibling-site: format conventions match `action-replay.ts`
 *     RecordedStep shape (action, outcome, timestamp, note)
 *   - QB#13 no env reads
 */

// ── Types ────────────────────────────────────────────────────────────

/**
 * One raw entry as recorded by `action-replay.ts` or any caller that
 * tracks computer-use steps. Compatible with `RecordedStep` but
 * deliberately broader: callers from outside the replay subsystem can
 * pass their own shape without coercing.
 */
export interface RawActionEntry {
  readonly timestamp: number;
  readonly action: {
    readonly type: string;
    readonly target?: string;
    readonly coords?: { readonly x: number; readonly y: number };
    readonly text?: string;
  };
  /** base64 string OR `{base64}` wrapper OR null/undefined. Verbatim
   *  entries keep this; summarized entries drop it (the whole point). */
  readonly screenshot?: string | { readonly base64: string } | null;
  readonly outcome: "success" | "failure" | "skipped";
  readonly notes?: string;
}

export type SummaryFormat = "xml" | "markdown" | "compact";

export interface CompactedHistoryOptions {
  /** How many tail entries to keep raw. Default 5 (UI-TARS default). */
  readonly verbatimTailCount?: number;
  /** Encoding for the older-entries summary. Default "xml" — matches
   *  UI-TARS + GenericAgent and is the most explicit for LLM parsing. */
  readonly summaryFormat?: SummaryFormat;
  /** Include (x, y) in the summary when present. Default false because
   *  coords almost never help the model re-plan and inflate tokens. */
  readonly includeCoords?: boolean;
}

export interface CompactedHistory {
  /** Last N raw entries, in their original order. */
  readonly verbatim: readonly RawActionEntry[];
  /** Structured summary string for the older entries. "" if none. */
  readonly summary: string;
  readonly totalSteps: number;
  readonly compressedSteps: number;
}

// ── Constants ────────────────────────────────────────────────────────

const DEFAULT_VERBATIM_TAIL = 5;
const DEFAULT_FORMAT: SummaryFormat = "xml";
const TEXT_MAX_CHARS = 100;
const ELLIPSIS = "...";

// ── Helpers ──────────────────────────────────────────────────────────

function clampTail(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_VERBATIM_TAIL;
  if (!Number.isFinite(raw)) return DEFAULT_VERBATIM_TAIL;
  if (raw < 0) return 0;
  return Math.floor(raw);
}

function pickFormat(raw: SummaryFormat | undefined): SummaryFormat {
  if (raw === "xml" || raw === "markdown" || raw === "compact") return raw;
  return DEFAULT_FORMAT;
}

/** Trim a free-form string to TEXT_MAX_CHARS, preserving full token
 *  intent. The cap lives at module scope so tests can assert it. */
function trimText(input: string): string {
  if (input.length <= TEXT_MAX_CHARS) return input;
  // Reserve room for the ellipsis so the total stays at TEXT_MAX_CHARS.
  const head = input.slice(0, TEXT_MAX_CHARS - ELLIPSIS.length);
  return `${head}${ELLIPSIS}`;
}

/** Minimal XML-attribute escape. Covers the five characters that can
 *  break a single-tag round-trip: & < > " '. Numeric refs are the
 *  safest form because every XML parser must accept them. */
function escapeXmlAttr(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charAt(i);
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&apos;";
    else out += ch;
  }
  return out;
}

interface NormalizedEntry {
  readonly stepNumber: number;
  readonly type: string;
  readonly target: string | null;
  readonly text: string | null;
  readonly coords: { readonly x: number; readonly y: number } | null;
  readonly outcome: RawActionEntry["outcome"];
  readonly notes: string | null;
}

function normalize(entry: RawActionEntry, stepNumber: number): NormalizedEntry {
  const target =
    typeof entry.action.target === "string" && entry.action.target.length > 0
      ? entry.action.target
      : null;
  const text =
    typeof entry.action.text === "string" && entry.action.text.length > 0
      ? trimText(entry.action.text)
      : null;
  const coords =
    entry.action.coords &&
    Number.isFinite(entry.action.coords.x) &&
    Number.isFinite(entry.action.coords.y)
      ? { x: entry.action.coords.x, y: entry.action.coords.y }
      : null;
  const notes =
    typeof entry.notes === "string" && entry.notes.length > 0 ? trimText(entry.notes) : null;
  return {
    stepNumber,
    type: entry.action.type,
    target,
    text,
    coords,
    outcome: entry.outcome,
    notes,
  };
}

function formatXmlLine(n: NormalizedEntry, includeCoords: boolean): string {
  const attrs: string[] = [`step="${n.stepNumber}"`, `type="${escapeXmlAttr(n.type)}"`];
  if (n.target) attrs.push(`target="${escapeXmlAttr(n.target)}"`);
  if (n.text) attrs.push(`text="${escapeXmlAttr(n.text)}"`);
  if (includeCoords && n.coords) {
    attrs.push(`x="${n.coords.x}"`);
    attrs.push(`y="${n.coords.y}"`);
  }
  attrs.push(`outcome="${n.outcome}"`);
  if (n.notes) attrs.push(`notes="${escapeXmlAttr(n.notes)}"`);
  return `<step ${attrs.join(" ")} />`;
}

function formatMarkdownLine(n: NormalizedEntry, includeCoords: boolean): string {
  const parts: string[] = [];
  parts.push(`- step ${n.stepNumber}:`);
  parts.push(n.type);
  if (n.target) parts.push(n.target);
  if (n.text) parts.push(`"${n.text}"`);
  if (includeCoords && n.coords) parts.push(`@(${n.coords.x},${n.coords.y})`);
  const head = parts.join(" ");
  const trail = n.notes ? ` (${n.notes})` : "";
  return `${head} -> ${n.outcome}${trail}`;
}

function formatCompactLine(n: NormalizedEntry, includeCoords: boolean): string {
  const innerParts: string[] = [];
  if (n.target) innerParts.push(n.target);
  if (n.text) innerParts.push(`"${n.text}"`);
  if (includeCoords && n.coords) innerParts.push(`${n.coords.x},${n.coords.y}`);
  const inner = innerParts.join(" ");
  const flag = n.outcome === "success" ? "ok" : n.outcome === "failure" ? "fail" : "skip";
  const notes = n.notes ? ` # ${n.notes}` : "";
  return `[${n.stepNumber}] ${n.type}(${inner}) ${flag}${notes}`;
}

function formatLine(n: NormalizedEntry, fmt: SummaryFormat, includeCoords: boolean): string {
  if (fmt === "xml") return formatXmlLine(n, includeCoords);
  if (fmt === "markdown") return formatMarkdownLine(n, includeCoords);
  return formatCompactLine(n, includeCoords);
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Split a raw action history into a verbatim tail + a structured
 * textual summary of the older entries.
 *
 * Pure function. Same input → same output. Input is never mutated; the
 * `verbatim` array reuses the original entries by reference (they are
 * already typed `readonly`, and we never write into them).
 *
 * Step numbering is 1-based and reflects position in the ORIGINAL list,
 * so summary line `step="3"` corresponds to entries[2]. This matches
 * how UI-TARS and GenericAgent number history for the model.
 */
export function compactActionHistory(
  entries: readonly RawActionEntry[],
  options: CompactedHistoryOptions = {},
): CompactedHistory {
  const tailCount = clampTail(options.verbatimTailCount);
  const fmt = pickFormat(options.summaryFormat);
  const includeCoords = options.includeCoords === true;

  const total = entries.length;

  if (total === 0) {
    return Object.freeze({
      verbatim: Object.freeze([]) as readonly RawActionEntry[],
      summary: "",
      totalSteps: 0,
      compressedSteps: 0,
    });
  }

  // Slice point: anything before `splitAt` is summarized; anything at
  // or after `splitAt` is kept verbatim. Math.max prevents negative
  // slices when tailCount > total.
  const splitAt = Math.max(0, total - tailCount);
  const olderEntries = entries.slice(0, splitAt);
  const tailEntries = entries.slice(splitAt);

  const summary =
    olderEntries.length === 0
      ? ""
      : olderEntries
          .map((entry, idx) => formatLine(normalize(entry, idx + 1), fmt, includeCoords))
          .join("\n");

  return Object.freeze({
    verbatim: Object.freeze(tailEntries.slice()) as readonly RawActionEntry[],
    summary,
    totalSteps: total,
    compressedSteps: olderEntries.length,
  });
}

// Re-exported for tests + downstream callers that want to assert the
// trim cap WITHOUT redefining the constant.
export const ACTION_HISTORY_TEXT_MAX_CHARS = TEXT_MAX_CHARS;

/**
 * results-log — Append-only TSV log for autoresearch loop results.
 *
 * Port of the `results.tsv` pattern from karpathy/autoresearch. Each
 * line is one experimental run's outcome. The format is intentionally
 * simple — six tab-separated columns, no header line that changes,
 * grep-friendly, append-only — so the loop can write fast and humans
 * can sed/awk it without parsing.
 *
 * Why TSV (not JSONL):
 *   - karpathy's pattern: human-readable in `cat`, sortable by column
 *     in `sort -k2 -n`, diffable in plain `diff`.
 *   - JSON parsers can break on a malformed line; TSV with a single
 *     column count is robustly recoverable.
 *   - The simplicity-criterion gate (kept|discarded) reads as a single
 *     column, so `awk -F'\t' '$5=="kept"'` is the report query.
 *
 * Why append-only:
 *   - History is the artifact. Rewrites lose the "what we tried but
 *     discarded" record that's the whole point of autopilot loops.
 *   - Concurrent writers can append without coordinating; readers tail.
 *
 * Quality bars:
 *   - QB#1 immutable: ResultRow is readonly; serializer never mutates
 *   - QB#3 honest: parse returns ok:false for malformed lines instead
 *     of throwing or silently dropping data
 *   - QB#7 stateless: no module-level state; file path passed by caller
 *   - QB#11 sibling-site: this is the runtime caller for the
 *     "simplicity criterion" gate that budgeted-research.ts already
 *     references in its docstring (per the comp-research audit)
 */

import { promises as fs } from "node:fs";
import { dirname } from "node:path";

// ── Public types ─────────────────────────────────────────────────────

/** Decision the loop made about a single experimental run. */
export type ResultStatus = "kept" | "discarded" | "crashed" | "skipped";

export interface ResultRow {
  /** ISO 8601 UTC timestamp of when the row was written. */
  readonly timestamp: string;
  /** Stable run identifier — must be unique across the log. */
  readonly runId: string;
  /** What the run was trying to accomplish (one short sentence). */
  readonly objective: string;
  /** A scalar quality metric to enable monotonic comparisons. */
  readonly metric: number;
  /** Whether the loop kept this run's output, discarded it, or it
   *  failed. Matches the autoresearch loop's keep/discard decision. */
  readonly status: ResultStatus;
  /** A short human description (no tabs / no newlines). */
  readonly description: string;
}

export interface ParseResult {
  readonly ok: boolean;
  readonly row?: ResultRow;
  readonly error?: string;
}

// ── Encoding ─────────────────────────────────────────────────────────

const COLUMN_COUNT = 6;
const COLUMN_DELIMITER = "\t";
const ROW_DELIMITER = "\n";

/**
 * Sanitize a string field — strips tab + newline (the delimiters) so a
 * malicious description can't break the column count.
 */
function sanitize(s: string): string {
  return s.replace(/[\t\r\n]/g, " ").trim();
}

/**
 * Serialize a single row to a TSV line (no trailing newline; caller
 * decides how to join). Pure: never throws on valid input.
 */
export function serializeRow(row: ResultRow): string {
  const cols = [
    sanitize(row.timestamp),
    sanitize(row.runId),
    sanitize(row.objective),
    Number.isFinite(row.metric) ? row.metric.toString() : "NaN",
    row.status,
    sanitize(row.description),
  ];
  return cols.join(COLUMN_DELIMITER);
}

/**
 * Parse a TSV line back into a row. Returns ok:false on malformed input
 * — never throws so a single bad line can't crash a tail-reader.
 */
export function parseRow(line: string): ParseResult {
  if (line.length === 0 || line.startsWith("#")) {
    return { ok: false, error: "empty or comment line" };
  }
  const cols = line.split(COLUMN_DELIMITER);
  if (cols.length !== COLUMN_COUNT) {
    return { ok: false, error: `expected ${COLUMN_COUNT} columns, got ${cols.length}` };
  }
  const [timestamp, runId, objective, metricStr, statusStr, description] = cols as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const metric = Number.parseFloat(metricStr);
  if (!Number.isFinite(metric)) {
    return { ok: false, error: `metric "${metricStr}" is not a finite number` };
  }
  if (!isStatus(statusStr)) {
    return { ok: false, error: `status "${statusStr}" is not a known ResultStatus` };
  }
  return {
    ok: true,
    row: Object.freeze({
      timestamp,
      runId,
      objective,
      metric,
      status: statusStr,
      description,
    }),
  };
}

function isStatus(s: string): s is ResultStatus {
  return s === "kept" || s === "discarded" || s === "crashed" || s === "skipped";
}

// ── File-level operations (caller-controlled side effects) ───────────

/**
 * Append one row to the log file. Creates the parent dir if missing.
 * Uses an O_APPEND-style write so concurrent appenders do not interleave
 * partial lines (Node's `appendFile` translates to O_APPEND on POSIX).
 */
export async function appendRow(filePath: string, row: ResultRow): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true });
  const line = serializeRow(row) + ROW_DELIMITER;
  await fs.appendFile(filePath, line, { encoding: "utf8" });
}

/**
 * Read all parseable rows from a log file. Malformed lines are
 * skipped and reported in `errors`. Caller decides whether to surface
 * the errors or treat the log as a best-effort source.
 */
export async function readRows(
  filePath: string,
): Promise<{ readonly rows: readonly ResultRow[]; readonly errors: readonly string[] }> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { rows: [], errors: [] };
    }
    throw err;
  }
  const rows: ResultRow[] = [];
  const errors: string[] = [];
  const lines = raw.split(ROW_DELIMITER);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined || line === "") continue;
    const r = parseRow(line);
    if (r.ok && r.row) {
      rows.push(r.row);
    } else {
      errors.push(`line ${i + 1}: ${r.error ?? "unknown"}`);
    }
  }
  return {
    rows: Object.freeze(rows) as readonly ResultRow[],
    errors: Object.freeze(errors) as readonly string[],
  };
}

// ── Simplicity-criterion gate ────────────────────────────────────────

/**
 * Karpathy's gate: when two runs achieve the same metric, prefer the
 * SIMPLER one (lower description length, or earlier timestamp as
 * tiebreaker). Returns the row that should be kept; the other should
 * be marked `status: "discarded"`.
 *
 * Pure: takes two rows and returns the keeper.
 */
export function applySimplicityCriterion(a: ResultRow, b: ResultRow): ResultRow {
  if (a.metric !== b.metric) {
    // Higher metric wins (assume "more is better"). Callers wanting
    // "less is better" should negate the metric upstream.
    return a.metric > b.metric ? a : b;
  }
  if (a.description.length !== b.description.length) {
    return a.description.length < b.description.length ? a : b;
  }
  // Tiebreak: earlier wins.
  return a.timestamp <= b.timestamp ? a : b;
}

/**
 * Apply the simplicity criterion across a full results set, returning
 * one keeper per `objective`. Useful for compacting a long log into a
 * "best run per goal" summary.
 */
export function bestRunPerObjective(rows: readonly ResultRow[]): readonly ResultRow[] {
  const byObjective = new Map<string, ResultRow>();
  for (const row of rows) {
    if (row.status === "crashed" || row.status === "skipped") continue;
    const incumbent = byObjective.get(row.objective);
    byObjective.set(row.objective, incumbent ? applySimplicityCriterion(incumbent, row) : row);
  }
  return Object.freeze([...byObjective.values()]) as readonly ResultRow[];
}

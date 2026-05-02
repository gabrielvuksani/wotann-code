/**
 * eval-observability — RagaAI-Catalyst-style telemetry surface.
 *
 * Records eval runs to a JSONL file and provides aggregation queries
 * for the dashboard / CLI. The persistence path defaults to
 * `~/.wotann/eval-runs.jsonl`; callers can inject any directory for
 * tests or alternate user homes.
 *
 * Each record is one append-only line — never rewritten — so the file
 * is durable under concurrent writers. Aggregation is a streaming
 * `readFileSync` + line-split because the file is small in normal
 * operation (one line per eval run, capped via rotation).
 *
 * Quality bars
 *   QB #6  honest abstention — `getEvalStats` returns null fields when
 *          there's nothing to compute, never lies with `0`.
 *   QB #7  per-instance state via `EvalRunStore` class; module-level
 *          state is config only (`DEFAULT_FILE_NAME`).
 *   QB #13 zero `process.env` reads — paths are passed in.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

// ── Record shape ─────────────────────────────────────────

/**
 * One persisted eval run record. All fields are required except the
 * optional ones — which become `null` in the JSONL file when missing.
 */
export interface EvalRunRecord {
  /** Stable run id; callers generate (uuid / nanoid / timestamp). */
  readonly runId: string;
  /** ISO-8601 timestamp string. */
  readonly timestamp: string;
  /** The prompt under evaluation. */
  readonly prompt: string;
  /** Provider name (e.g. "claude-sonnet-4-7", "gpt-5", "gemini"). */
  readonly provider: string;
  /** Score in [0, 1]. NaN = abstention; we serialize as null. */
  readonly score: number;
  /** USD cost. null = unknown. */
  readonly costUsd: number | null;
  /** Wall-clock ms. null = unknown. */
  readonly latencyMs: number | null;
  /** W3C trace context id, if any. */
  readonly traceId: string | null;
  /** Optional caller-defined metadata. */
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

/** Aggregate stats produced from a stream of run records. */
export interface EvalStats {
  readonly runId: string;
  readonly totalRecords: number;
  /** Mean score across non-NaN records. null when all NaN / empty. */
  readonly meanScore: number | null;
  /** Min / max score. null when all NaN / empty. */
  readonly minScore: number | null;
  readonly maxScore: number | null;
  /** Sum of cost across records that reported it. null when none did. */
  readonly totalCostUsd: number | null;
  /** Mean latency across records that reported it. null when none did. */
  readonly meanLatencyMs: number | null;
  /** Distinct providers seen (sorted ascending by name). */
  readonly providers: readonly string[];
}

// ── File path helpers ────────────────────────────────────

const DEFAULT_FILE_NAME = "eval-runs.jsonl";

/**
 * Default path: `~/.wotann/eval-runs.jsonl`. Pure: relies only on
 * `os.homedir()` (allowed — same path the rest of the telemetry layer
 * uses).
 */
export function defaultEvalRunsPath(): string {
  return join(homedir(), ".wotann", DEFAULT_FILE_NAME);
}

// ── Serialization helpers ────────────────────────────────

interface SerializedRecord {
  readonly runId: string;
  readonly timestamp: string;
  readonly prompt: string;
  readonly provider: string;
  readonly score: number | null;
  readonly costUsd: number | null;
  readonly latencyMs: number | null;
  readonly traceId: string | null;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

function serialize(record: EvalRunRecord): SerializedRecord {
  return {
    runId: record.runId,
    timestamp: record.timestamp,
    prompt: record.prompt,
    provider: record.provider,
    score: Number.isNaN(record.score) ? null : record.score,
    costUsd: record.costUsd,
    latencyMs: record.latencyMs,
    traceId: record.traceId,
    metadata: record.metadata,
  };
}

function deserialize(line: string): SerializedRecord | null {
  if (line.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Partial<SerializedRecord>;
  if (typeof r.runId !== "string" || typeof r.provider !== "string") return null;
  // Other fields can be missing — we'll treat them as nulls.
  return {
    runId: r.runId,
    timestamp: r.timestamp ?? "",
    prompt: r.prompt ?? "",
    provider: r.provider,
    score: typeof r.score === "number" ? r.score : null,
    costUsd: typeof r.costUsd === "number" ? r.costUsd : null,
    latencyMs: typeof r.latencyMs === "number" ? r.latencyMs : null,
    traceId: typeof r.traceId === "string" ? r.traceId : null,
    metadata: typeof r.metadata === "object" && r.metadata !== null ? r.metadata : {},
  };
}

// ── Store ────────────────────────────────────────────────

/**
 * Per-instance store for eval run records. Use `defaultEvalRunsPath()`
 * for the default file location, or pass your own path in tests.
 */
export class EvalRunStore {
  constructor(private readonly filePath: string) {}

  /** Append a record. Creates parent dir + file as needed. */
  recordEvalRun(record: EvalRunRecord): void {
    if (record.runId.length === 0) {
      throw new Error("eval-observability: runId is required");
    }
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const line = JSON.stringify(serialize(record));
    appendFileSync(this.filePath, line + "\n", "utf-8");
  }

  /**
   * Read all records for a given runId. Records with malformed JSON
   * are silently skipped (defensive — JSONL files corrupted by a
   * partial write should NOT crash the dashboard).
   */
  readRunRecords(runId: string): readonly SerializedRecord[] {
    if (!existsSync(this.filePath)) return [];
    const contents = readFileSync(this.filePath, "utf-8");
    const lines = contents.split("\n");
    const out: SerializedRecord[] = [];
    for (const line of lines) {
      const record = deserialize(line);
      if (record !== null && record.runId === runId) out.push(record);
    }
    return out;
  }

  /** Aggregate stats for a runId. Returns honest nulls when fields
   *  cannot be computed. */
  getEvalStats(runId: string): EvalStats {
    const records = this.readRunRecords(runId);
    if (records.length === 0) {
      return {
        runId,
        totalRecords: 0,
        meanScore: null,
        minScore: null,
        maxScore: null,
        totalCostUsd: null,
        meanLatencyMs: null,
        providers: [],
      };
    }
    let scoreSum = 0;
    let scoreCount = 0;
    let scoreMin = Number.POSITIVE_INFINITY;
    let scoreMax = Number.NEGATIVE_INFINITY;
    let costSum = 0;
    let costCount = 0;
    let latencySum = 0;
    let latencyCount = 0;
    const providers = new Set<string>();
    for (const record of records) {
      providers.add(record.provider);
      if (record.score !== null && !Number.isNaN(record.score)) {
        scoreSum += record.score;
        scoreCount += 1;
        if (record.score < scoreMin) scoreMin = record.score;
        if (record.score > scoreMax) scoreMax = record.score;
      }
      if (record.costUsd !== null) {
        costSum += record.costUsd;
        costCount += 1;
      }
      if (record.latencyMs !== null) {
        latencySum += record.latencyMs;
        latencyCount += 1;
      }
    }
    return {
      runId,
      totalRecords: records.length,
      meanScore: scoreCount > 0 ? scoreSum / scoreCount : null,
      minScore: scoreCount > 0 ? scoreMin : null,
      maxScore: scoreCount > 0 ? scoreMax : null,
      totalCostUsd: costCount > 0 ? costSum : null,
      meanLatencyMs: latencyCount > 0 ? latencySum / latencyCount : null,
      providers: [...providers].sort(),
    };
  }
}

// ── Convenience top-level functions ──────────────────────

/**
 * Record a run to the default JSONL file at `~/.wotann/eval-runs.jsonl`.
 * Pure convenience over the class API.
 */
export function recordEvalRun(record: EvalRunRecord): void {
  new EvalRunStore(defaultEvalRunsPath()).recordEvalRun(record);
}

/** Read aggregate stats from the default file. */
export function getEvalStats(runId: string): EvalStats {
  return new EvalRunStore(defaultEvalRunsPath()).getEvalStats(runId);
}

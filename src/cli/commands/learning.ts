/**
 * `wotann learning` — read-only CLI surface over the learning subsystem.
 *
 * The learning pipeline (src/learning/, ~5920 LOC) runs inside the
 * KairosDaemon and accumulates state in two places:
 *
 *   1. SQLite (`<wotannDir>/memory.db`)
 *      - `memory_entries` rows where `block_type='patterns'`  (PatternCrystallizer)
 *      - `decision_log`   rows                                 (DecisionLedger)
 *      - `memory_entries` rows where `block_type='cases'`      (cross-session lessons mirror)
 *
 *   2. Filesystem (`<wotannDir>/`)
 *      - `.dreams/*.json`   per-phase artefacts (daemon)
 *      - `dreams/*.json`    per-phase artefacts (dream-runner)
 *      - `DREAMS.md`        human-readable diary
 *      - `LESSONS.md`       accumulated gotchas (loadable via dream-runner)
 *      - `decisions.json`   ledger snapshot (when persistToDisk was called)
 *
 * This handler is INTENTIONALLY decoupled from KairosDaemon / WotannRuntime:
 *   - opening the daemon would spin up provider clients, hooks, schedulers.
 *   - the CLI must stay snappy and not race the live daemon for locks.
 *
 * Pure handler — returns a `LearningCommandResult` with `lines` for the
 * caller (`src/index.ts`) to print. No process.exit, no console.* writes.
 *
 * WOTANN quality bars honoured:
 *   - QB #6  honest failures: missing DB / dir → empty-state lines, never throw.
 *   - QB #7  per-call state: a fresh SQLite handle per call; closed before return.
 *   - QB #11 scope-bounded: only reads .wotann; never writes.
 *   - QB #13 strict equality for action dispatch (no string-includes drift).
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

// ── Types ─────────────────────────────────────────────────────────────────

export type LearningAction = "dreams" | "patterns" | "decisions" | "lessons" | "stats";

export interface LearningCommandOptions {
  readonly action: LearningAction;

  /**
   * The WOTANN data directory to read from. Production wires this to
   * `resolveWotannHome()`; tests pass a tmpdir. The handler treats the
   * directory as opaque — it may or may not exist.
   */
  readonly wotannDir: string;

  /**
   * Maximum number of rows to return per listing. Defaults to 50.
   * Used to keep the terminal output bounded.
   */
  readonly limit?: number;
}

export interface LearningCommandResult {
  readonly success: boolean;
  readonly action: LearningAction;
  readonly lines: readonly string[];
  readonly error?: string;
}

// ── Constants ─────────────────────────────────────────────────────────────

const DEFAULT_LIMIT = 50;
const TRUNCATE_LEN = 120;

// ── Entry point ───────────────────────────────────────────────────────────

export async function runLearningCommand(
  options: LearningCommandOptions,
): Promise<LearningCommandResult> {
  switch (options.action) {
    case "dreams":
      return handleDreams(options);
    case "patterns":
      return handlePatterns(options);
    case "decisions":
      return handleDecisions(options);
    case "lessons":
      return handleLessons(options);
    case "stats":
      return handleStats(options);
    default: {
      const exhaustive: never = options.action;
      return {
        success: false,
        action: options.action,
        lines: [],
        error: `unknown action: ${String(exhaustive)}`,
      };
    }
  }
}

// ── Internal: SQLite handle (read-only, closed on every call) ─────────────

/**
 * Open the WOTANN memory.db read-only. Returns null if the DB file is
 * absent — callers MUST treat that as an empty-state, not an error
 * (QB #6 honest fallback).
 */
function openDbReadOnly(wotannDir: string): Database.Database | null {
  const dbPath = join(wotannDir, "memory.db");
  if (!existsSync(dbPath)) return null;
  try {
    // readonly+fileMustExist makes a corrupt or zero-length file fail loudly
    // rather than silently creating an empty DB.
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function safeClose(db: Database.Database | null): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // Best-effort; never blocks the result.
  }
}

function truncate(s: string, n = TRUNCATE_LEN): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
}

// ── Dreams ────────────────────────────────────────────────────────────────

/**
 * Dreams are stored as JSON files in `<wotannDir>/.dreams/` (daemon path)
 * AND `<wotannDir>/dreams/` (dream-runner path). We read both and merge.
 *
 * Each file is one phase artefact (light-candidates.json, rem-signals.json)
 * OR a per-dream record. We surface filename, mtime, size, and a short
 * synopsis derived from the JSON top-level keys.
 */
interface DreamRow {
  readonly id: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly source: string;
}

function readDreamFiles(dir: string): readonly DreamRow[] {
  if (!existsSync(dir)) return [];
  let entries: readonly string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }

  const rows: DreamRow[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (!s.isFile()) continue;

    // Synthesize a short summary from the top-level JSON keys + size.
    let summary = `${s.size} bytes`;
    try {
      const raw = readFileSync(full, "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed !== null && typeof parsed === "object") {
        const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 4);
        if (keys.length > 0) summary = `${s.size}B | keys: ${keys.join(", ")}`;
      } else if (Array.isArray(parsed)) {
        summary = `${s.size}B | array[${parsed.length}]`;
      }
    } catch {
      // Malformed JSON — surface the bytes count.
    }

    rows.push({
      id: name,
      summary: truncate(summary),
      createdAt: s.mtime.toISOString(),
      source: dir,
    });
  }
  return rows;
}

function handleDreams(opts: LearningCommandOptions): LearningCommandResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const dotDreams = readDreamFiles(join(opts.wotannDir, ".dreams"));
  const dirDreams = readDreamFiles(join(opts.wotannDir, "dreams"));
  const all = [...dotDreams, ...dirDreams].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (all.length === 0) {
    return {
      success: true,
      action: "dreams",
      lines: [
        "no dreams yet",
        `(searched ${join(opts.wotannDir, ".dreams")} and ${join(opts.wotannDir, "dreams")})`,
      ],
    };
  }

  const limited = all.slice(0, limit);
  const lines: string[] = [`Dreams (${limited.length} of ${all.length}):`];
  for (const d of limited) {
    lines.push(`  ${d.createdAt}  ${d.id}`);
    lines.push(`    ${d.summary}`);
  }
  return { success: true, action: "dreams", lines };
}

// ── Patterns ──────────────────────────────────────────────────────────────

interface PatternRow {
  readonly id: string;
  readonly key: string;
  readonly value: string;
  readonly createdAt: string;
}

function handlePatterns(opts: LearningCommandOptions): LearningCommandResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const db = openDbReadOnly(opts.wotannDir);
  if (!db) {
    return {
      success: true,
      action: "patterns",
      lines: ["no patterns yet", `(memory.db not found in ${opts.wotannDir})`],
    };
  }
  try {
    let rows: readonly PatternRow[];
    try {
      rows = db
        .prepare(
          `SELECT id, key, value, created_at as createdAt
             FROM memory_entries
            WHERE block_type = 'patterns' OR layer = 'patterns'
            ORDER BY created_at DESC
            LIMIT ?`,
        )
        .all(limit) as readonly PatternRow[];
    } catch (err) {
      return {
        success: true,
        action: "patterns",
        lines: [
          "no patterns yet",
          `(schema unavailable: ${err instanceof Error ? err.message : "unknown"})`,
        ],
      };
    }
    if (rows.length === 0) {
      return {
        success: true,
        action: "patterns",
        lines: ["no patterns yet", "(no rows matched block_type='patterns')"],
      };
    }
    const lines: string[] = [`Patterns (${rows.length}):`];
    for (const r of rows) {
      lines.push(`  ${r.createdAt}  ${r.key}`);
      lines.push(`    ${truncate(r.value)}`);
    }
    return { success: true, action: "patterns", lines };
  } finally {
    safeClose(db);
  }
}

// ── Decisions ─────────────────────────────────────────────────────────────

interface DecisionRow {
  readonly id: string;
  readonly decision: string;
  readonly rationale: string;
  readonly alternatives: string | null;
  readonly createdAt: string;
}

function handleDecisions(opts: LearningCommandOptions): LearningCommandResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const db = openDbReadOnly(opts.wotannDir);
  if (!db) {
    return {
      success: true,
      action: "decisions",
      lines: ["no decisions yet", `(memory.db not found in ${opts.wotannDir})`],
    };
  }
  try {
    let rows: readonly DecisionRow[];
    try {
      rows = db
        .prepare(
          `SELECT id, decision, rationale, alternatives, created_at as createdAt
             FROM decision_log
            ORDER BY created_at DESC
            LIMIT ?`,
        )
        .all(limit) as readonly DecisionRow[];
    } catch (err) {
      return {
        success: true,
        action: "decisions",
        lines: [
          "no decisions yet",
          `(schema unavailable: ${err instanceof Error ? err.message : "unknown"})`,
        ],
      };
    }
    if (rows.length === 0) {
      return {
        success: true,
        action: "decisions",
        lines: ["no decisions yet", "(decision_log is empty)"],
      };
    }
    const lines: string[] = [`Decisions (${rows.length}):`];
    for (const r of rows) {
      lines.push(`  ${r.createdAt}  ${truncate(r.decision, 80)}`);
      lines.push(`    rationale: ${truncate(r.rationale)}`);
      if (r.alternatives && r.alternatives.length > 0) {
        lines.push(`    alternatives: ${truncate(r.alternatives)}`);
      }
    }
    return { success: true, action: "decisions", lines };
  } finally {
    safeClose(db);
  }
}

// ── Lessons ───────────────────────────────────────────────────────────────

/**
 * LESSONS.md is structured as `## Gotcha: <description>` blocks with
 * `**Severity:**`, `**Source:**`, `**Date:**`, `**Applied:**` lines.
 * We parse the headings only — that's the load-bearing data.
 */
function handleLessons(opts: LearningCommandOptions): LearningCommandResult {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const lessonsPath = join(opts.wotannDir, "LESSONS.md");
  if (!existsSync(lessonsPath)) {
    return {
      success: true,
      action: "lessons",
      lines: ["no lessons yet", `(${lessonsPath} not found)`],
    };
  }

  let raw: string;
  try {
    raw = readFileSync(lessonsPath, "utf-8");
  } catch (err) {
    return {
      success: false,
      action: "lessons",
      lines: [],
      error: err instanceof Error ? err.message : "unknown",
    };
  }

  // Split on `## Gotcha:` boundaries. The first element is the file
  // header (everything before the first heading) — drop it.
  const blocks = raw.split(/^## Gotcha:/m).slice(1);
  if (blocks.length === 0) {
    return {
      success: true,
      action: "lessons",
      lines: ["no lessons yet", "(LESSONS.md has no `## Gotcha:` blocks)"],
    };
  }

  interface LessonRow {
    readonly description: string;
    readonly severity: string;
    readonly date: string;
  }
  const rows: LessonRow[] = blocks.map((block) => {
    const firstLine = block.split(/\r?\n/, 1)[0] ?? "";
    const sev = block.match(/\*\*Severity:\*\*\s*([^\n]+)/);
    const date = block.match(/\*\*Date:\*\*\s*([^\n]+)/);
    return {
      description: firstLine.trim(),
      severity: (sev?.[1] ?? "unknown").trim(),
      date: (date?.[1] ?? "unknown").trim(),
    };
  });

  // Newest first by ISO date string ordering (YYYY-MM-DD sorts lexicographically).
  const sorted = [...rows].sort((a, b) => b.date.localeCompare(a.date));
  const limited = sorted.slice(0, limit);

  const lines: string[] = [`Lessons (${limited.length} of ${rows.length}):`];
  for (const r of limited) {
    lines.push(`  ${r.date}  [${r.severity}]  ${truncate(r.description)}`);
  }
  return { success: true, action: "lessons", lines };
}

// ── Stats ─────────────────────────────────────────────────────────────────

function handleStats(opts: LearningCommandOptions): LearningCommandResult {
  const lines: string[] = ["Learning subsystem stats:"];

  // Dreams = file count across both candidate dirs.
  const dotDreams = readDreamFiles(join(opts.wotannDir, ".dreams"));
  const dirDreams = readDreamFiles(join(opts.wotannDir, "dreams"));
  lines.push(`  dreams:     ${dotDreams.length + dirDreams.length}`);

  // Patterns + decisions from SQLite.
  let patternCount = 0;
  let decisionCount = 0;
  const db = openDbReadOnly(opts.wotannDir);
  if (db) {
    try {
      try {
        const row = db
          .prepare(
            `SELECT COUNT(*) as c FROM memory_entries
              WHERE block_type = 'patterns' OR layer = 'patterns'`,
          )
          .get() as { c: number } | undefined;
        patternCount = row?.c ?? 0;
      } catch {
        patternCount = 0;
      }
      try {
        const row = db.prepare(`SELECT COUNT(*) as c FROM decision_log`).get() as
          | { c: number }
          | undefined;
        decisionCount = row?.c ?? 0;
      } catch {
        decisionCount = 0;
      }
    } finally {
      safeClose(db);
    }
  }
  lines.push(`  patterns:   ${patternCount}`);
  lines.push(`  decisions:  ${decisionCount}`);

  // Lessons count = number of `## Gotcha:` headings in LESSONS.md.
  let lessonCount = 0;
  const lessonsPath = join(opts.wotannDir, "LESSONS.md");
  if (existsSync(lessonsPath)) {
    try {
      const raw = readFileSync(lessonsPath, "utf-8");
      // Count headings by splitting; the leading slice-1 mirrors handleLessons.
      lessonCount = raw.split(/^## Gotcha:/m).slice(1).length;
    } catch {
      lessonCount = 0;
    }
  }
  lines.push(`  lessons:    ${lessonCount}`);

  const total = dotDreams.length + dirDreams.length + patternCount + decisionCount + lessonCount;
  lines.push(`  ── total:   ${total} learned items`);

  return { success: true, action: "stats", lines };
}

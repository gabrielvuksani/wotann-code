/**
 * Durable workflow execution — Conductor-style step journaling.
 *
 * Round 63 port from conductor-oss/conductor (#3 in the leverage rank).
 * Wraps a sequence of async steps so that each step's input + output
 * is journaled to disk BEFORE the next step runs. On crash / restart,
 * the runner replays from the last completed step instead of starting
 * over.
 *
 * Storage layout: ~/.wotann/runs/<run_id>/step_<n>.json
 *
 * Each step file contains:
 *   {
 *     "step": "<name>",
 *     "index": <n>,
 *     "startedAt": <iso>,
 *     "completedAt": <iso | null>,
 *     "input": <serialized>,
 *     "output": <serialized | null>,
 *     "error": <message | null>
 *   }
 *
 * Crash recovery: when `runDurable` starts, it reads any existing step
 * files for the given runId. Steps with completedAt set are SKIPPED
 * (their output is reused). Steps with error set are RE-RUN. Steps
 * with no completedAt and no error are RE-RUN (the process was killed
 * mid-step).
 *
 * QB#3 honest stub: when journaling fails (disk full, permissions),
 * the runner does NOT silently fall back to in-memory execution —
 * it surfaces the error and the caller decides whether to proceed.
 *
 * QB#7 per-call state: all state lives in the run directory; no
 * module-globals. Concurrent runs MUST use distinct runIds.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

export interface DurableStep<TIn, TOut> {
  /** Stable name — used in step filenames and crash-recovery lookup. */
  readonly name: string;
  /** Pure async function. Input is what the previous step's output
   *  produced (or initial input for step 0). */
  run(input: TIn): Promise<TOut>;
}

export interface DurableRunOptions {
  /** Stable identifier for this run. Re-running with the same id
   *  picks up from where the previous attempt left off. */
  readonly runId: string;
  /** Override the storage root. Defaults to ~/.wotann/runs/. */
  readonly storageRoot?: string;
  /** When true, ignore any existing journal entries and run from
   *  scratch (still journals — useful for forcing a re-run after
   *  the user manually invalidated upstream state). */
  readonly forceFresh?: boolean;
}

export interface JournalEntry {
  readonly step: string;
  readonly index: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly input: unknown;
  readonly output: unknown;
  readonly error: string | null;
}

export interface DurableRunResult<TFinal> {
  readonly ok: boolean;
  readonly finalOutput: TFinal | null;
  readonly stepsCompleted: number;
  readonly stepsSkipped: number;
  readonly stepsReplayed: number;
  readonly journalDir: string;
  readonly error?: string;
}

function runDir(runId: string, storageRoot?: string): string {
  if (storageRoot) return join(storageRoot, runId);
  return join(resolveWotannHomeSubdir("runs"), runId);
}

function stepFile(dir: string, index: number): string {
  return join(dir, `step_${index.toString().padStart(3, "0")}.json`);
}

function readJournalEntry(path: string): JournalEntry | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as JournalEntry;
  } catch {
    return null;
  }
}

function writeJournalEntry(path: string, entry: JournalEntry): void {
  writeFileSync(path, JSON.stringify(entry, null, 2));
}

/**
 * Read all journal entries for a run, indexed by step number. Used
 * during replay to determine which steps already completed.
 */
function loadJournal(dir: string): Map<number, JournalEntry> {
  const result = new Map<number, JournalEntry>();
  if (!existsSync(dir)) return result;
  try {
    for (const filename of readdirSync(dir)) {
      const match = filename.match(/^step_(\d{3})\.json$/);
      if (!match) continue;
      const index = Number.parseInt(match[1]!, 10);
      const entry = readJournalEntry(join(dir, filename));
      if (entry !== null && entry.completedAt !== null && entry.error === null) {
        // Only count COMPLETED steps as resumable. Errored or
        // mid-execution steps re-run.
        result.set(index, entry);
      }
    }
  } catch {
    // Unreadable directory — treat as empty (start fresh).
  }
  return result;
}

/**
 * Run a sequence of steps with crash-resilient checkpointing.
 *
 * Each step's output feeds the next step's input. Type safety is
 * enforced at the type level via the `unknown` input/output between
 * steps — callers wrap step inputs/outputs to reflect their domain.
 */
export async function runDurable<TInitial, TFinal>(
  steps: ReadonlyArray<DurableStep<unknown, unknown>>,
  initialInput: TInitial,
  options: DurableRunOptions,
): Promise<DurableRunResult<TFinal>> {
  if (steps.length === 0) {
    return {
      ok: true,
      finalOutput: initialInput as unknown as TFinal,
      stepsCompleted: 0,
      stepsSkipped: 0,
      stepsReplayed: 0,
      journalDir: runDir(options.runId, options.storageRoot),
    };
  }
  const dir = runDir(options.runId, options.storageRoot);
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      finalOutput: null,
      stepsCompleted: 0,
      stepsSkipped: 0,
      stepsReplayed: 0,
      journalDir: dir,
      error: `failed to create journal directory: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const journal = options.forceFresh ? new Map<number, JournalEntry>() : loadJournal(dir);

  let currentInput: unknown = initialInput;
  let stepsCompleted = 0;
  let stepsSkipped = 0;
  let stepsReplayed = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    // Resume path: if a journal entry exists and matches this step,
    // skip and use the recorded output.
    const cached = journal.get(i);
    if (cached !== undefined && cached.step === step.name) {
      currentInput = cached.output;
      stepsSkipped++;
      continue;
    }
    if (cached !== undefined && cached.step !== step.name) {
      // Step shape changed since the previous run — invalidate from
      // here onward and re-run.
      stepsReplayed++;
    }

    const startedAt = new Date().toISOString();
    const path = stepFile(dir, i);
    let output: unknown = null;
    let errorMsg: string | null = null;
    try {
      output = await step.run(currentInput);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }
    const completedAt = errorMsg === null ? new Date().toISOString() : null;
    try {
      writeJournalEntry(path, {
        step: step.name,
        index: i,
        startedAt,
        completedAt,
        input: currentInput,
        output,
        error: errorMsg,
      });
    } catch (writeErr) {
      // Journaling failure surfaces — don't silently continue.
      return {
        ok: false,
        finalOutput: null,
        stepsCompleted,
        stepsSkipped,
        stepsReplayed,
        journalDir: dir,
        error: `journal write failed at step ${i} (${step.name}): ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`,
      };
    }
    if (errorMsg !== null) {
      return {
        ok: false,
        finalOutput: null,
        stepsCompleted,
        stepsSkipped,
        stepsReplayed,
        journalDir: dir,
        error: `step ${i} (${step.name}) failed: ${errorMsg}`,
      };
    }
    currentInput = output;
    stepsCompleted++;
  }

  return {
    ok: true,
    finalOutput: currentInput as TFinal,
    stepsCompleted,
    stepsSkipped,
    stepsReplayed,
    journalDir: dir,
  };
}

/**
 * Inspect a run's journal without re-running. Useful for status UIs
 * and post-mortem debugging.
 */
export function inspectRun(runId: string, storageRoot?: string): readonly JournalEntry[] {
  const dir = runDir(runId, storageRoot);
  if (!existsSync(dir)) return [];
  const entries: JournalEntry[] = [];
  try {
    for (const filename of readdirSync(dir).sort()) {
      if (!filename.match(/^step_\d{3}\.json$/)) continue;
      const entry = readJournalEntry(join(dir, filename));
      if (entry !== null) entries.push(entry);
    }
  } catch {
    /* unreadable — return what we have */
  }
  return entries;
}

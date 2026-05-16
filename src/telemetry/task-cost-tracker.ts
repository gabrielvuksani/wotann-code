/**
 * task-cost-tracker — per-task spend accumulator + circuit breaker.
 *
 * Closes finding #3 of the 2026-05-16 competitor audit. Perplexity
 * Computer ships a live credit counter; Cline ships the "Spend Limit
 * Reached" interrupt. WOTANN had session-level cost readout
 * (`src/ui/cost-readout.ts`) but no per-task accumulator and no hard
 * spend cap — long autopilot runs could quietly chew through a budget.
 *
 * What this module is
 * ───────────────────
 *   - A pure-TS state container. No I/O, no clocks beyond the caller's
 *     own timestamps. Suitable for embedding inside the runtime, the
 *     TUI, the desktop dashboard, OR an iOS view.
 *   - One `TaskCostTracker` per process. Multiple in-flight tasks
 *     coexist — each is keyed by a stable `taskId`.
 *
 * What this module is NOT
 * ───────────────────────
 *   - It is NOT a billing source-of-truth. The provider-level cost
 *     tracker (`src/telemetry/cost-tracker.ts`) still owns USD math
 *     based on per-model rate cards. This module just records the
 *     deltas a caller hands it.
 *   - It does NOT block the LLM call directly. Callers consult
 *     `checkCap(taskId)` before each turn and decide what to do when
 *     `exceededBy > 0`. The default UI pattern is to surface a
 *     blocking modal / TUI banner so the user can raise the cap or
 *     stop the task.
 *
 * Quality bars
 *   - QB#1 immutability: every getter returns a fresh snapshot — the
 *     internal map is private and never handed out.
 *   - QB#7 per-call state: the tracker is a class with explicit
 *     constructor; one instance per runtime. Caller decides scope.
 *   - QB#6 honest fallback: unknown task id returns a structured
 *     `{ ok: false, reason }` rather than throwing.
 */

// ── Types ─────────────────────────────────────────────────────────────────

export interface TaskCostSnapshot {
  readonly taskId: string;
  readonly label: string;
  /** USD spent so far on this task. */
  readonly totalUsd: number;
  /** Spend cap (USD) if configured. `null` = unlimited. */
  readonly capUsd: number | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Number of model turns recorded. */
  readonly turns: number;
  /** ms-since-epoch when the task started. */
  readonly startedAt: number;
  /** ms-since-epoch of most recent recordTurn. */
  readonly lastTurnAt: number;
}

export interface SpendCapCheck {
  readonly ok: boolean;
  /** Remaining USD before the cap is hit. `null` when unlimited. */
  readonly remainingUsd: number | null;
  /** When the cap is exceeded, by how much (USD). 0 otherwise. */
  readonly exceededBy: number;
  /** Caller-readable explanation for UIs. */
  readonly reason: string;
}

export interface StartTaskOptions {
  readonly label?: string;
  /** Hard spend cap in USD. Omit for unlimited. */
  readonly capUsd?: number;
  /** Caller-supplied timestamp. Defaults to `Date.now()`. */
  readonly now?: number;
}

export interface RecordTurnInput {
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly now?: number;
}

export interface TrackerResult {
  readonly ok: true;
  readonly snapshot: TaskCostSnapshot;
}

export interface TrackerError {
  readonly ok: false;
  readonly reason: string;
}

// ── Internal mutable record (never exposed via getter) ───────────────────

interface TaskRecord {
  taskId: string;
  label: string;
  totalUsd: number;
  capUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  startedAt: number;
  lastTurnAt: number;
}

// ── Class ────────────────────────────────────────────────────────────────

export class TaskCostTracker {
  private readonly tasks = new Map<string, TaskRecord>();

  /**
   * Begin tracking a task. Returns a fresh snapshot reflecting the
   * starting state. Calling twice with the same `taskId` RESETS — the
   * runtime should generate a unique id per task (UUID or
   * monotonic-counter), so collisions imply a caller bug.
   */
  startTask(taskId: string, options: StartTaskOptions = {}): TrackerResult | TrackerError {
    if (!taskId || taskId.length === 0) {
      return { ok: false, reason: "taskId must be a non-empty string" };
    }
    if (options.capUsd !== undefined && (options.capUsd < 0 || !Number.isFinite(options.capUsd))) {
      return {
        ok: false,
        reason: `capUsd must be a finite non-negative number (got ${options.capUsd})`,
      };
    }
    const now = options.now ?? Date.now();
    const record: TaskRecord = {
      taskId,
      label: options.label ?? taskId,
      totalUsd: 0,
      capUsd: options.capUsd ?? null,
      inputTokens: 0,
      outputTokens: 0,
      turns: 0,
      startedAt: now,
      lastTurnAt: now,
    };
    this.tasks.set(taskId, record);
    return { ok: true, snapshot: this.snapshot(record) };
  }

  /**
   * Record a single LLM turn against the running task. Accumulates
   * usd + tokens, bumps the turn counter, updates `lastTurnAt`.
   * Returns the post-update snapshot.
   *
   * Rejects negative / non-finite inputs (a buggy cost-tracker
   * upstream shouldn't quietly poison the meter).
   */
  recordTurn(taskId: string, input: RecordTurnInput): TrackerResult | TrackerError {
    const record = this.tasks.get(taskId);
    if (!record) {
      return { ok: false, reason: `unknown task: ${taskId}` };
    }
    if (!Number.isFinite(input.costUsd) || input.costUsd < 0) {
      return { ok: false, reason: `costUsd must be a finite non-negative number` };
    }
    if (!Number.isFinite(input.inputTokens) || input.inputTokens < 0) {
      return { ok: false, reason: `inputTokens must be a finite non-negative number` };
    }
    if (!Number.isFinite(input.outputTokens) || input.outputTokens < 0) {
      return { ok: false, reason: `outputTokens must be a finite non-negative number` };
    }
    record.totalUsd += input.costUsd;
    record.inputTokens += input.inputTokens;
    record.outputTokens += input.outputTokens;
    record.turns += 1;
    record.lastTurnAt = input.now ?? Date.now();
    return { ok: true, snapshot: this.snapshot(record) };
  }

  /**
   * Read the current snapshot for a task. Returns a structured error
   * when the task id is unknown — never throws.
   */
  getTask(taskId: string): TrackerResult | TrackerError {
    const record = this.tasks.get(taskId);
    if (!record) {
      return { ok: false, reason: `unknown task: ${taskId}` };
    }
    return { ok: true, snapshot: this.snapshot(record) };
  }

  /**
   * Check the spend cap. Always returns a `SpendCapCheck`; when the
   * task is unlimited (`capUsd === null`) the result is always `ok`
   * with `remainingUsd: null`. The caller decides what to do on a
   * negative result — typically surface a UI prompt to extend the cap
   * or abort the task.
   */
  checkCap(taskId: string): SpendCapCheck {
    const record = this.tasks.get(taskId);
    if (!record) {
      return {
        ok: false,
        remainingUsd: 0,
        exceededBy: 0,
        reason: `unknown task: ${taskId}`,
      };
    }
    if (record.capUsd === null) {
      return {
        ok: true,
        remainingUsd: null,
        exceededBy: 0,
        reason: "no spend cap set",
      };
    }
    const remaining = record.capUsd - record.totalUsd;
    if (remaining < 0) {
      return {
        ok: false,
        remainingUsd: 0,
        exceededBy: -remaining,
        reason: `spend cap exceeded by $${(-remaining).toFixed(3)}`,
      };
    }
    return {
      ok: true,
      remainingUsd: remaining,
      exceededBy: 0,
      reason: `spend cap ok — $${remaining.toFixed(3)} remaining of $${record.capUsd.toFixed(2)}`,
    };
  }

  /**
   * Adjust the spend cap on a live task. Use case: user sees the
   * "exceeded" interrupt and chooses "extend by $5".
   */
  setCap(taskId: string, newCapUsd: number | null): TrackerResult | TrackerError {
    const record = this.tasks.get(taskId);
    if (!record) {
      return { ok: false, reason: `unknown task: ${taskId}` };
    }
    if (newCapUsd !== null && (newCapUsd < 0 || !Number.isFinite(newCapUsd))) {
      return {
        ok: false,
        reason: `capUsd must be null or a finite non-negative number (got ${newCapUsd})`,
      };
    }
    record.capUsd = newCapUsd;
    return { ok: true, snapshot: this.snapshot(record) };
  }

  /**
   * End a task, returning a final snapshot then dropping the record.
   * Idempotent — calling on an unknown id is a structured failure.
   */
  endTask(taskId: string): TrackerResult | TrackerError {
    const record = this.tasks.get(taskId);
    if (!record) {
      return { ok: false, reason: `unknown task: ${taskId}` };
    }
    this.tasks.delete(taskId);
    return { ok: true, snapshot: this.snapshot(record) };
  }

  /** Snapshot every live task — used by dashboards. Returns a frozen array. */
  listTasks(): readonly TaskCostSnapshot[] {
    return Object.freeze(Array.from(this.tasks.values()).map((r) => this.snapshot(r)));
  }

  /** Snapshot factory — copies the mutable record into an immutable view. */
  private snapshot(record: TaskRecord): TaskCostSnapshot {
    return Object.freeze({
      taskId: record.taskId,
      label: record.label,
      totalUsd: record.totalUsd,
      capUsd: record.capUsd,
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      turns: record.turns,
      startedAt: record.startedAt,
      lastTurnAt: record.lastTurnAt,
    });
  }
}

// ── Formatter — per-task version of cost-readout.ts ───────────────────────

/**
 * Render a per-task cost banner — pure, deterministic, ASCII-only.
 * Format: "<label> · $0.024 / $1.00 · 3 turns · 12K in / 4K out"
 * When no cap: "<label> · $0.024 · 3 turns · 12K in / 4K out"
 *
 * The TUI / iOS / desktop hosts pick this up and drop it into whatever
 * width-aware row layout they use. Same formatting conventions as
 * `formatCostReadout` so the two banners stay visually consistent.
 */
export function formatTaskCostReadout(snapshot: TaskCostSnapshot): string {
  const costSegment =
    snapshot.capUsd === null
      ? formatUsd(snapshot.totalUsd)
      : `${formatUsd(snapshot.totalUsd)} / ${formatUsd(snapshot.capUsd)}`;
  const turnsSegment = `${snapshot.turns} turn${snapshot.turns === 1 ? "" : "s"}`;
  const tokensSegment = `${formatTokens(snapshot.inputTokens)} in / ${formatTokens(snapshot.outputTokens)} out`;
  return [snapshot.label, costSegment, turnsSegment, tokensSegment].join(" · ");
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return "$0.000";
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

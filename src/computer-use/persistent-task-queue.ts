/**
 * persistent-task-queue — typed task queue persisted to disk via
 * `atomicWriteJson`. Models the "OpenAI Operator 7-day" pattern where
 * a task can keep running across browser restarts, and lets WOTANN's
 * computer-agent enqueue work to be picked up by the daemon.
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  OpenAI Operator background mode — long-running tasks are persisted
 *    server-side with conversation_id semantics so a client can poll
 *    after restart:
 *    https://developers.openai.com/api/docs/guides/background
 *    "Allows requests to be queued and processed asynchronously. You
 *     can poll while the request is queued or in_progress."
 *    "Response objects are saved for 30 days by default" — i.e. a TTL
 *    pattern, default longer than 7 days.
 *  ChatGPT Atlas's agent mode + Comet schedule features both keep
 *    long-horizon plans persisted across the local browser process.
 *
 * WOTANN ships a 7-day default TTL (matching widely-cited Operator
 * persistence) with explicit `cancelExpired` API so the caller can
 * tune. Pure data layer + atomic write — no daemon, no scheduler.
 *
 * QUALITY BARS
 *   - QB#1 immutable: tasks + queue are `readonly`, ops return new
 *     copies
 *   - QB#6 honest stub: load returns `{ ok: false }` for missing or
 *     malformed files; never throws into the caller
 *   - QB#7 stateless: queue passed through; no module-level cache
 *   - QB#11 sibling-site: writes via `src/utils/atomic-write.ts`
 *     (same helper used by long-horizon-runner, code-graph)
 *   - QB#13 no env reads
 */

import { readFile } from "node:fs/promises";
import { atomicWriteJson } from "../utils/atomic-write.js";

// ── Types ────────────────────────────────────────────────────────────

export type TaskStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled" | "expired";

export interface PersistentTask {
  readonly id: string;
  readonly description: string;
  readonly createdAt: number;
  /** ms timestamp at which this task expires. */
  readonly expiresAt: number;
  readonly status: TaskStatus;
  readonly attempts: number;
  /** Optional caller payload — opaque to the queue. */
  readonly payload?: Readonly<Record<string, string>>;
  /** Optional last-error string for failed/cancelled tasks. */
  readonly lastError?: string;
}

export interface TaskQueue {
  readonly version: 1;
  readonly tasks: readonly PersistentTask[];
}

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// ── Construction + serialization ─────────────────────────────────────

export function emptyQueue(): TaskQueue {
  return Object.freeze({
    version: 1 as const,
    tasks: Object.freeze([]) as readonly PersistentTask[],
  });
}

export interface EnqueueOptions {
  readonly ttlMs?: number;
  readonly payload?: Readonly<Record<string, string>>;
  readonly now?: () => number;
}

export function enqueue(
  queue: TaskQueue,
  id: string,
  description: string,
  opts: EnqueueOptions = {},
): TaskQueue {
  if (queue.tasks.some((t) => t.id === id)) return queue;
  const now = (opts.now ?? Date.now)();
  const ttl = opts.ttlMs ?? SEVEN_DAYS_MS;
  const task: PersistentTask = Object.freeze({
    id,
    description,
    createdAt: now,
    expiresAt: now + ttl,
    status: "pending" as TaskStatus,
    attempts: 0,
    ...(opts.payload !== undefined ? { payload: Object.freeze({ ...opts.payload }) } : {}),
  });
  return Object.freeze({
    version: 1 as const,
    tasks: Object.freeze([...queue.tasks, task]) as readonly PersistentTask[],
  });
}

/** Pop the next pending task that is not expired. Returns the
 *  updated queue + the dequeued task (or null). The returned task
 *  has status="running" and attempts incremented. */
export function dequeue(
  queue: TaskQueue,
  now: () => number = Date.now,
): { readonly queue: TaskQueue; readonly task: PersistentTask | null } {
  const t = now();
  let picked: PersistentTask | null = null;
  const next = queue.tasks.map((task) => {
    if (picked !== null) return task;
    if (task.status !== "pending") return task;
    if (task.expiresAt <= t) return task;
    const updated: PersistentTask = Object.freeze({
      ...task,
      status: "running" as TaskStatus,
      attempts: task.attempts + 1,
    });
    picked = updated;
    return updated;
  });
  return {
    queue: Object.freeze({
      version: 1 as const,
      tasks: Object.freeze(next) as readonly PersistentTask[],
    }),
    task: picked,
  };
}

/** Mark a task with a terminal status. */
export function setStatus(
  queue: TaskQueue,
  id: string,
  status: TaskStatus,
  lastError?: string,
): TaskQueue {
  return Object.freeze({
    version: 1 as const,
    tasks: Object.freeze(
      queue.tasks.map((t) => {
        if (t.id !== id) return t;
        return Object.freeze({ ...t, status, ...(lastError !== undefined ? { lastError } : {}) });
      }),
    ) as readonly PersistentTask[],
  });
}

/** Cancel any pending or running tasks whose `expiresAt` is past. */
export function cancelExpired(queue: TaskQueue, now: () => number = Date.now): TaskQueue {
  const t = now();
  let changed = false;
  const next = queue.tasks.map((task) => {
    if (task.status !== "pending" && task.status !== "running") return task;
    if (task.expiresAt > t) return task;
    changed = true;
    return Object.freeze({ ...task, status: "expired" as TaskStatus });
  });
  if (!changed) return queue;
  return Object.freeze({
    version: 1 as const,
    tasks: Object.freeze(next) as readonly PersistentTask[],
  });
}

/** Aggregate counts. */
export function summarize(queue: TaskQueue): Readonly<Record<TaskStatus, number>> {
  const counts: Record<TaskStatus, number> = {
    pending: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    expired: 0,
  };
  for (const t of queue.tasks) counts[t.status] += 1;
  return Object.freeze(counts);
}

// ── Persistence ──────────────────────────────────────────────────────

export interface LoadResult {
  readonly ok: boolean;
  readonly queue: TaskQueue;
  readonly error?: string;
}

/** Atomically write the queue to disk. Caller chooses the path
 *  (typically `~/.wotann/persistent-tasks.json`). */
export async function saveQueue(path: string, queue: TaskQueue): Promise<void> {
  await atomicWriteJson(path, queue);
}

/** Load a queue from disk. Returns an empty queue (with ok:false +
 *  error reason) if the file is missing or malformed. Honest stub —
 *  never throws. */
export async function loadQueue(path: string): Promise<LoadResult> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, queue: emptyQueue(), error: `read:${msg}` };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, queue: emptyQueue(), error: "not-an-object" };
    }
    const obj = parsed as Partial<TaskQueue>;
    if (obj.version !== 1) {
      return {
        ok: false,
        queue: emptyQueue(),
        error: `unsupported version ${String(obj.version)}`,
      };
    }
    if (!Array.isArray(obj.tasks)) {
      return { ok: false, queue: emptyQueue(), error: "tasks not array" };
    }
    return {
      ok: true,
      queue: Object.freeze({
        version: 1 as const,
        tasks: Object.freeze(obj.tasks.slice()) as readonly PersistentTask[],
      }),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, queue: emptyQueue(), error: `parse:${msg}` };
  }
}

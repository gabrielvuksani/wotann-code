/**
 * multi-tab-orchestrator — typed parallel-tab task dispatch.
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  Perplexity Comet — "synthesize information across all open tabs":
 *    https://www.perplexity.ai/comet
 *    "If you have ten research tabs open, you can ask Comet to
 *     summarize findings across all of them."
 *  ChatGPT Atlas — January 2026 update added Tab Groups:
 *    https://www.macrumors.com/2026/01/22/chatgpt-atlas-update-adds-tab-groups/
 *  browser-use & Skyvern run multiple tabs in parallel for batch
 *    workflows like comparison shopping.
 *
 * WOTANN's orchestrator is the dispatch + state-machine layer: a list
 * of `TabSession` records, each with its own task queue and lifecycle
 * state. The actual driver (Chrome bridge / Playwright / Camoufox) is
 * INJECTED — orchestrator is data + dispatcher only, mirroring
 * `runAtomicAction(driver)` from src/browser/atomic-actions.ts.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every session + task record is `readonly`,
 *     transitions return new copies
 *   - QB#6 honest stub: dispatchOne returns `{ ok, ... }`; never throws
 *   - QB#7 stateless: orchestrator state is passed through; no
 *     module-level mutable state
 *   - QB#11 sibling-site: this file does NOT duplicate tab-registry.ts.
 *     tab-registry tracks live CDP tabs; this is a higher-level
 *     planner record + dispatcher.
 *   - QB#13 no env reads
 */

// ── Types ────────────────────────────────────────────────────────────

export type TabState = "pending" | "running" | "succeeded" | "failed" | "cancelled";

export interface TabTask {
  readonly id: string;
  readonly description: string;
  readonly url?: string;
  readonly createdAt: number;
}

export interface TabSession {
  readonly id: string;
  readonly state: TabState;
  readonly queue: readonly TabTask[];
  readonly currentIndex: number;
  readonly history: readonly {
    readonly taskId: string;
    readonly state: TabState;
    readonly note: string;
  }[];
}

export interface MultiTabState {
  readonly sessions: readonly TabSession[];
  readonly maxParallel: number;
}

export interface DispatchOptions {
  readonly driver: TabDriver;
  /** Cap on number of running tabs at once. */
  readonly maxParallel?: number;
}

export interface DispatchResult {
  readonly nextState: MultiTabState;
  readonly dispatched: readonly { readonly sessionId: string; readonly taskId: string }[];
}

/** Caller-provided driver. Each call corresponds to one task on one
 *  tab. Returns a free-form note + status for history. */
export interface TabDriver {
  runTask(
    session: TabSession,
    task: TabTask,
  ): Promise<{ readonly state: TabState; readonly note: string }>;
}

// ── Construction ─────────────────────────────────────────────────────

export function createMultiTabState(maxParallel: number): MultiTabState {
  if (!Number.isFinite(maxParallel) || maxParallel < 1) {
    return Object.freeze({
      sessions: Object.freeze([]) as readonly TabSession[],
      maxParallel: 1,
    });
  }
  return Object.freeze({
    sessions: Object.freeze([]) as readonly TabSession[],
    maxParallel,
  });
}

export function openSession(state: MultiTabState, id: string): MultiTabState {
  if (state.sessions.some((s) => s.id === id)) return state;
  const next: TabSession = Object.freeze({
    id,
    state: "pending" as TabState,
    queue: Object.freeze([]) as readonly TabTask[],
    currentIndex: 0,
    history: Object.freeze([]) as readonly TabSession["history"][number][],
  });
  return Object.freeze({
    sessions: Object.freeze([...state.sessions, next]) as readonly TabSession[],
    maxParallel: state.maxParallel,
  });
}

export function enqueueTask(state: MultiTabState, sessionId: string, task: TabTask): MultiTabState {
  return Object.freeze({
    sessions: state.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return Object.freeze({
        ...s,
        queue: Object.freeze([...s.queue, task]) as readonly TabTask[],
      });
    }),
    maxParallel: state.maxParallel,
  });
}

export function cancelSession(state: MultiTabState, sessionId: string): MultiTabState {
  return Object.freeze({
    sessions: state.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return Object.freeze({
        ...s,
        state: "cancelled" as TabState,
      });
    }),
    maxParallel: state.maxParallel,
  });
}

// ── State transitions ────────────────────────────────────────────────

function withSessionState(s: TabSession, st: TabState): TabSession {
  return Object.freeze({ ...s, state: st });
}

function appendHistory(s: TabSession, taskId: string, st: TabState, note: string): TabSession {
  return Object.freeze({
    ...s,
    history: Object.freeze([
      ...s.history,
      { taskId, state: st, note },
    ]) as readonly TabSession["history"][number][],
  });
}

function advanceIndex(s: TabSession): TabSession {
  return Object.freeze({ ...s, currentIndex: s.currentIndex + 1 });
}

// ── Dispatch ─────────────────────────────────────────────────────────

function pickRunnable(state: MultiTabState, cap: number): readonly TabSession[] {
  const running = state.sessions.filter((s) => s.state === "running").length;
  if (running >= cap) return [];
  const slots = cap - running;
  return state.sessions
    .filter(
      (s) => (s.state === "pending" || s.state === "running") && s.currentIndex < s.queue.length,
    )
    .slice(0, slots);
}

/**
 * Run one dispatch cycle: pick up to maxParallel pending tabs and run
 * the next task on each. Returns the new state + the list of
 * dispatched tasks.
 *
 * Honest stub: driver errors are caught and folded into history;
 * the orchestrator does not throw.
 */
export async function dispatchOne(
  state: MultiTabState,
  options: DispatchOptions,
): Promise<DispatchResult> {
  const cap = options.maxParallel ?? state.maxParallel;
  const candidates = pickRunnable(state, cap);
  const dispatched: { sessionId: string; taskId: string }[] = [];

  if (candidates.length === 0) {
    return {
      nextState: state,
      dispatched: Object.freeze([]) as readonly { sessionId: string; taskId: string }[],
    };
  }

  // Promote candidates to "running" before awaiting any driver calls
  // so the dispatcher's view of which tabs are running is consistent
  // even if the driver awaits for a long time.
  let nextSessions = state.sessions.map((s) => {
    if (candidates.some((c) => c.id === s.id)) return withSessionState(s, "running");
    return s;
  });

  await Promise.all(
    candidates.map(async (s) => {
      const task = s.queue[s.currentIndex];
      if (!task) return;
      dispatched.push({ sessionId: s.id, taskId: task.id });
      try {
        const r = await options.driver.runTask(s, task);
        nextSessions = nextSessions.map((sx) => {
          if (sx.id !== s.id) return sx;
          let updated = appendHistory(sx, task.id, r.state, r.note);
          updated = advanceIndex(updated);
          // If session has more queued tasks, return to "pending";
          // else terminal state.
          if (r.state === "failed" || r.state === "cancelled") {
            return withSessionState(updated, r.state);
          }
          if (updated.currentIndex >= updated.queue.length) {
            return withSessionState(updated, r.state === "succeeded" ? "succeeded" : r.state);
          }
          return withSessionState(updated, "pending");
        });
      } catch (err) {
        const note = err instanceof Error ? err.message : String(err);
        nextSessions = nextSessions.map((sx) => {
          if (sx.id !== s.id) return sx;
          const updated = appendHistory(sx, task.id, "failed", `driver:throw:${note}`);
          return withSessionState(advanceIndex(updated), "failed");
        });
      }
    }),
  );

  return {
    nextState: Object.freeze({
      sessions: Object.freeze(nextSessions) as readonly TabSession[],
      maxParallel: state.maxParallel,
    }),
    dispatched: Object.freeze(dispatched) as readonly { sessionId: string; taskId: string }[],
  };
}

/** Aggregate counts of session states — useful for the UI dashboard. */
export function summarizeState(state: MultiTabState): Readonly<Record<TabState, number>> {
  const counts: Record<TabState, number> = {
    pending: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const s of state.sessions) counts[s.state] += 1;
  return Object.freeze(counts);
}

/**
 * action-replay — record-replay sessions for computer-use action
 * sequences. Pure data layer + a typed replay execution shape that
 * defers all I/O to an injected executor.
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  Warp's "Block" / replay primitive — every command in Warp is a
 *    self-contained record, replayable from history:
 *    https://docs.warp.dev/features/blocks
 *  OpenAI Operator computer-use replays the screenshot + action
 *    history on each turn:
 *    https://developers.openai.com/api/docs/guides/tools-computer-use
 *  Anthropic Computer Use guidance — "Keep a log of all actions for
 *    troubleshooting":
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *
 * The combination matters: Warp shows that PER-BLOCK replay (vs raw
 * scrollback grep) is the affordance users actually want for
 * debugging, and frontier products' action logs look identical in
 * shape — `{action, observation, timestamp}`. WOTANN ships a typed
 * record format + a rate-limited replay loop that asks for
 * confirmation when an action's sensitivity would normally be gated.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every record + result is `readonly`
 *   - QB#6 honest stub: replay returns `{ ok: false, error }` per
 *     step; never throws into the loop
 *   - QB#7 stateless: session state passed through the API; no
 *     module-level mutation
 *   - QB#11 sibling-site: this module does NOT execute actions —
 *     dispatch is delegated to the injected executor (mirroring
 *     `runAtomicAction(driver)` in `src/browser/atomic-actions.ts`)
 *   - QB#13 no env reads
 */

import type { AtomicAction } from "./action-repertoire.js";

// ── Types ────────────────────────────────────────────────────────────

export interface RecordedStep {
  readonly index: number;
  readonly action: AtomicAction;
  /** A short outcome label e.g. "ok", "ok:got-text", "error:..." */
  readonly outcome: string;
  /** ms since unix epoch when recorded. */
  readonly timestamp: number;
  /** Optional caller-supplied notes. */
  readonly note?: string;
}

export interface ReplaySession {
  readonly id: string;
  readonly startedAt: number;
  readonly steps: readonly RecordedStep[];
}

export interface RecordOptions {
  readonly note?: string;
}

export type ReplayStepStatus = "ok" | "skipped" | "error" | "aborted";

export interface ReplayStepResult {
  readonly index: number;
  readonly status: ReplayStepStatus;
  readonly detail: string;
}

export interface ReplayReport {
  readonly sessionId: string;
  readonly results: readonly ReplayStepResult[];
  readonly stoppedEarly: boolean;
}

/** Caller-provided per-step executor. Returns a free-form outcome
 *  string and may signal an error via {error}. */
export interface ActionExecutor {
  execute(action: AtomicAction): Promise<{ readonly outcome: string; readonly error?: string }>;
}

/** Caller-provided per-step prompt for sensitive actions. Returning
 *  false aborts replay; returning true continues. */
export type ConfirmFn = (step: RecordedStep) => Promise<boolean>;

export interface ReplayOptions {
  readonly executor: ActionExecutor;
  /** Minimum delay between actions (ms). Default 0 = no rate limit. */
  readonly minDelayMs?: number;
  /** When true, every step prompts confirm() before executing. */
  readonly confirmEvery?: boolean;
  /** Predicate for which actions need confirmation. Ignored if
   *  `confirmEvery` is true. */
  readonly needsConfirm?: (action: AtomicAction) => boolean;
  /** Confirmation function (returns true to proceed). */
  readonly confirm?: ConfirmFn;
  /** When true, abort replay on first error. Default true. */
  readonly stopOnError?: boolean;
}

// ── Recording ────────────────────────────────────────────────────────

export function startRecording(id: string, now: () => number = Date.now): ReplaySession {
  return Object.freeze({
    id,
    startedAt: now(),
    steps: Object.freeze([]) as readonly RecordedStep[],
  });
}

export function appendStep(
  session: ReplaySession,
  action: AtomicAction,
  outcome: string,
  options: RecordOptions = {},
  now: () => number = Date.now,
): ReplaySession {
  const step: RecordedStep = Object.freeze({
    index: session.steps.length,
    action,
    outcome,
    timestamp: now(),
    ...(options.note !== undefined ? { note: options.note } : {}),
  });
  return Object.freeze({
    id: session.id,
    startedAt: session.startedAt,
    steps: Object.freeze([...session.steps, step]) as readonly RecordedStep[],
  });
}

// ── Serialization ────────────────────────────────────────────────────

export function serializeSession(s: ReplaySession): string {
  return JSON.stringify(s, null, 2);
}

export function deserializeSession(raw: string): ReplaySession | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Partial<ReplaySession>;
    if (typeof obj.id !== "string") return null;
    if (typeof obj.startedAt !== "number") return null;
    if (!Array.isArray(obj.steps)) return null;
    return Object.freeze({
      id: obj.id,
      startedAt: obj.startedAt,
      steps: Object.freeze(obj.steps.slice()) as readonly RecordedStep[],
    });
  } catch {
    return null;
  }
}

// ── Replay ───────────────────────────────────────────────────────────

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Replay a recorded session against an injected executor.
 * Honest stub: every step's outcome is folded into a `ReplayStepResult`
 * — errors don't throw out of the loop. Confirmation is delegated to
 * the caller via `confirm`. If `confirmEvery` is on but no confirm
 * function is given, the step is aborted.
 */
export async function replaySession(
  session: ReplaySession,
  options: ReplayOptions,
): Promise<ReplayReport> {
  const results: ReplayStepResult[] = [];
  const stopOnError = options.stopOnError ?? true;
  const delay = options.minDelayMs ?? 0;
  let stoppedEarly = false;

  for (let i = 0; i < session.steps.length; i += 1) {
    const step = session.steps[i];
    if (!step) continue;

    const needs = options.confirmEvery === true || (options.needsConfirm?.(step.action) ?? false);
    if (needs) {
      if (!options.confirm) {
        results.push({
          index: step.index,
          status: "aborted",
          detail: "no confirm function for sensitive step",
        });
        if (stopOnError) {
          stoppedEarly = true;
          break;
        }
        continue;
      }
      const ok = await options.confirm(step);
      if (!ok) {
        results.push({ index: step.index, status: "skipped", detail: "user declined" });
        if (stopOnError) {
          stoppedEarly = true;
          break;
        }
        continue;
      }
    }

    if (i > 0 && delay > 0) await sleep(delay);

    try {
      const r = await options.executor.execute(step.action);
      if (r.error) {
        results.push({ index: step.index, status: "error", detail: r.error });
        if (stopOnError) {
          stoppedEarly = true;
          break;
        }
      } else {
        results.push({ index: step.index, status: "ok", detail: r.outcome });
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ index: step.index, status: "error", detail });
      if (stopOnError) {
        stoppedEarly = true;
        break;
      }
    }
  }

  return Object.freeze({
    sessionId: session.id,
    results: Object.freeze(results) as readonly ReplayStepResult[],
    stoppedEarly,
  });
}

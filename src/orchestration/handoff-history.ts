/**
 * handoff-history — typed accumulator for ACP provider handoffs (goose c365e7b).
 *
 * Background: block/goose shipped a fix where the ACP provider's handoff
 * history was uninitialized — the first handoff between agents had no
 * record of WHO handed off to WHOM, so replay-style debug ("what did
 * agent A say to agent B before B failed?") was impossible.
 *
 * This module ports the typed-accumulator pattern. Stays out of the
 * existing `src/orchestration/handoffs.ts` (different file, different
 * lane) per the task's file-ownership boundary.
 *
 * Design:
 *   - Pure data: HandoffHistory is a frozen array of events.
 *   - `record` returns a NEW history (immutable append).
 *   - `replay` is a no-op view in this module — it returns the events
 *     in chronological order for the caller's renderer/debugger.
 *   - Payloads are JSON-clonable values only; we deep-freeze on insert
 *     so a careless caller can't mutate the historic record after the
 *     fact (Session 2 quality bar: per-session state, not module-global).
 *
 * Ported from: block/goose commit c365e7b (crates/goose/src/acp/provider.rs).
 */

// ── Public types ─────────────────────────────────────────

export type HandoffPayloadValue =
  | string
  | number
  | boolean
  | null
  | readonly HandoffPayloadValue[]
  | { readonly [key: string]: HandoffPayloadValue };

export interface HandoffEvent {
  /** Originating agent id. */
  readonly fromAgent: string;
  /** Target agent id. */
  readonly toAgent: string;
  /** Wall-clock ms when the handoff happened. */
  readonly ts: number;
  /** JSON-clonable payload describing the handoff. */
  readonly payload: HandoffPayloadValue;
}

export interface HandoffHistory {
  /** Events in chronological order. Frozen. */
  readonly events: readonly HandoffEvent[];
}

export const EMPTY_HANDOFF_HISTORY: HandoffHistory = Object.freeze({
  events: Object.freeze([] as readonly HandoffEvent[]),
});

// ── Pure helpers ────────────────────────────────────────

function isPayload(v: unknown): v is HandoffPayloadValue {
  if (v === null) return true;
  const t = typeof v;
  if (t === "string" || t === "number" || t === "boolean") return true;
  if (Array.isArray(v)) return v.every(isPayload);
  if (t === "object") {
    for (const key of Object.keys(v as object)) {
      const child = (v as Record<string, unknown>)[key];
      if (!isPayload(child)) return false;
    }
    return true;
  }
  return false;
}

function deepFreeze<T>(v: T): T {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    for (const item of v) deepFreeze(item);
    return Object.freeze(v) as T;
  }
  for (const key of Object.keys(v as object)) {
    deepFreeze((v as Record<string, unknown>)[key]);
  }
  return Object.freeze(v) as T;
}

export class InvalidHandoffEventError extends Error {
  constructor(reason: string) {
    super(`invalid handoff event: ${reason}`);
    this.name = "InvalidHandoffEventError";
  }
}

// ── Public API ──────────────────────────────────────────

/**
 * Append an event to the history. Returns a new history; the original
 * is untouched. Throws `InvalidHandoffEventError` for malformed input.
 */
export function record(history: HandoffHistory, event: HandoffEvent): HandoffHistory {
  if (typeof event.fromAgent !== "string" || event.fromAgent.length === 0) {
    throw new InvalidHandoffEventError("fromAgent missing");
  }
  if (typeof event.toAgent !== "string" || event.toAgent.length === 0) {
    throw new InvalidHandoffEventError("toAgent missing");
  }
  if (typeof event.ts !== "number" || !Number.isFinite(event.ts)) {
    throw new InvalidHandoffEventError("ts must be finite number");
  }
  if (!isPayload(event.payload)) {
    throw new InvalidHandoffEventError("payload must be JSON-clonable");
  }
  const frozen: HandoffEvent = deepFreeze({
    fromAgent: event.fromAgent,
    toAgent: event.toAgent,
    ts: event.ts,
    payload: event.payload,
  });
  const next = Object.freeze({
    events: Object.freeze([...history.events, frozen]),
  });
  return next;
}

/**
 * Return the events in chronological order. Pure read; the returned
 * array is the same reference as `history.events`.
 */
export function replay(history: HandoffHistory): readonly HandoffEvent[] {
  return history.events;
}

/**
 * Filter by `fromAgent` / `toAgent`. Returns a new array; pure.
 */
export function filterHandoffs(
  history: HandoffHistory,
  filter: Readonly<{ fromAgent?: string; toAgent?: string }>,
): readonly HandoffEvent[] {
  return history.events.filter((e) => {
    if (filter.fromAgent !== undefined && e.fromAgent !== filter.fromAgent) {
      return false;
    }
    if (filter.toAgent !== undefined && e.toAgent !== filter.toAgent) {
      return false;
    }
    return true;
  });
}

/**
 * Last event from a given agent — useful for "what did A just say?"
 * UI surfaces. Returns undefined when no match.
 */
export function lastFrom(history: HandoffHistory, fromAgent: string): HandoffEvent | undefined {
  for (let i = history.events.length - 1; i >= 0; i--) {
    const ev = history.events[i];
    if (ev !== undefined && ev.fromAgent === fromAgent) return ev;
  }
  return undefined;
}

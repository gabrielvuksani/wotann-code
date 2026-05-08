/**
 * Session rewind — undo the last N steps / messages of a session.
 *
 * Inspired by google/adk-python's `session.rewind(n)`. When an agent
 * goes off-track, /clearing the whole session loses too much context;
 * rewinding by N steps restores the conversation to a known-good state
 * while preserving everything before the bad turn.
 *
 * Two granularities:
 *   - rewindByMessages(session, n) — pure message-count truncate. Use
 *     when a single corrupted message needs to disappear.
 *   - rewindBySteps(session, n)    — turn-level rewind. A "step" is one
 *     user prompt plus all assistant + tool messages that followed it.
 *     Most user-facing /rewind UIs want this granularity.
 *
 * Both functions:
 *   - Return a new SessionState (immutable; never mutate input).
 *   - Recompute totalTokens / totalCost / toolCalls from the remaining
 *     messages, so the UI's denormalized stats stay accurate.
 *   - Return the original session unchanged when there is nothing to
 *     rewind (n ≤ 0, or there are fewer than n target events).
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — operates on plain SessionState; no provider hooks.
 *   - QB#3 Honest stub — `removed` is always returned so callers can show
 *     "rewound 4 messages" / "rewound 2 turns" in the UI.
 *   - QB#7 Per-call state — pure function over (session, n).
 */

import type { AgentMessage, SessionState } from "./types.js";

// ── Public API ─────────────────────────────────────────────────

export interface RewindResult {
  /** New session with messages truncated and aggregates recomputed. */
  readonly session: SessionState;
  /** Messages that were dropped (oldest-first), for caller-side undo/redo. */
  readonly removed: readonly AgentMessage[];
  /** True when the session changed. */
  readonly changed: boolean;
}

/**
 * Drop the last `n` messages from the session. Aggregates recompute.
 * `n ≤ 0` is a no-op. `n ≥ messages.length` clears all messages.
 */
export function rewindByMessages(session: SessionState, n: number): RewindResult {
  if (n <= 0 || session.messages.length === 0) {
    return { session, removed: Object.freeze([]), changed: false };
  }
  const dropCount = Math.min(n, session.messages.length);
  const remaining = session.messages.slice(0, session.messages.length - dropCount);
  const removed = session.messages.slice(session.messages.length - dropCount);
  return {
    session: rebuildAggregates(session, remaining),
    removed: Object.freeze(removed),
    changed: true,
  };
}

/**
 * Drop the last `n` user-bounded turns from the session. A "turn"
 * starts with a user message; everything after that user message
 * (assistant + tool messages) belongs to the same turn until the next
 * user message.
 *
 * Behaviour:
 *   - If there are fewer than `n` user messages, every message is
 *     dropped and the rewound session has an empty conversation.
 *   - If `n === 1`, the rewind removes the most recent user prompt
 *     plus everything after it.
 */
export function rewindBySteps(session: SessionState, n: number): RewindResult {
  if (n <= 0 || session.messages.length === 0) {
    return { session, removed: Object.freeze([]), changed: false };
  }
  const userIdxs = userMessageIndices(session.messages);
  if (userIdxs.length === 0) {
    // No user boundary present — fall back to dropping everything.
    return rewindByMessages(session, session.messages.length);
  }
  const cutPoint = n >= userIdxs.length ? 0 : (userIdxs[userIdxs.length - n] ?? 0);
  const remaining = session.messages.slice(0, cutPoint);
  const removed = session.messages.slice(cutPoint);
  if (removed.length === 0) {
    return { session, removed: Object.freeze([]), changed: false };
  }
  return {
    session: rebuildAggregates(session, remaining),
    removed: Object.freeze(removed),
    changed: true,
  };
}

/**
 * Number of user-bounded turns currently in the session. Useful for
 * UIs that render "rewind one of N turns" controls.
 */
export function turnCount(session: SessionState): number {
  return userMessageIndices(session.messages).length;
}

/**
 * Indices of every user-role message in the array. Returned in
 * ascending order so `[idxs.length - n]` gives the start of the Nth
 * most-recent turn.
 */
export function userMessageIndices(messages: readonly AgentMessage[]): readonly number[] {
  const out: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role === "user") out.push(i);
  }
  return out;
}

// ── Aggregate recomputation ────────────────────────────────────

function rebuildAggregates(session: SessionState, messages: readonly AgentMessage[]): SessionState {
  let totalTokens = 0;
  let totalCost = 0;
  let toolCalls = 0;
  for (const m of messages) {
    if (typeof m.tokensUsed === "number") totalTokens += m.tokensUsed;
    if (typeof m.cost === "number") totalCost += m.cost;
    if (m.toolName) toolCalls += 1;
  }
  return {
    ...session,
    messages,
    totalTokens,
    totalCost,
    toolCalls,
  };
}

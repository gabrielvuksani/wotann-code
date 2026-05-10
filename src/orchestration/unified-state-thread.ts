/**
 * unified-state-thread — One append-only event log that fuses
 * EXECUTION state (turns, tool calls, errors, retries) with BUSINESS
 * state (decisions, learnings, summaries) into a single serializable,
 * forkable thread.
 *
 * Ports factor #5 of humanlayer's 12-factor-agents:
 *   https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-05-unify-execution-state.md
 *
 * The 12-factor pattern argues against the conventional split between
 * "framework state" (current step, retry counter, errors) and "agent
 * state" (what the agent is doing, decisions, learnings). When the two
 * live in separate stores, you can't:
 *
 *   - Serialize the agent's full position to JSON in one shot
 *   - Resume a run on a different host without losing execution context
 *   - Fork the run for parallel speculation (same prefix, divergent suffix)
 *   - Replay deterministically for debugging
 *   - Compose multi-agent workflows where one agent reads another's thread
 *
 * Unifying them into ONE append-only event log fixes all five.
 *
 * Each Event is a small immutable record. The thread is the readonly
 * concatenation. Helpers are pure: they take a thread and return a
 * NEW thread (or a derived view). There is no in-place mutation.
 *
 * Quality bars:
 *   - QB#1 immutable: every event is Object.frozen, every thread is
 *     Object.frozen, every events array is Object.frozen
 *   - QB#3 honest: deserialize returns a tagged Result, never throws
 *     on malformed input. checkpoint hash is the literal SHA-256
 *     of canonical JSON, not a wishful "approximation"
 *   - QB#7 stateless: zero module-level state. Every helper threads
 *     state through arguments + return values
 *   - QB#11 sibling-site: composes existing TS types from
 *     /src/orchestration/ (string ids, ts as ms-since-epoch, the
 *     same `readonly` discipline as multi-model-arena.ts)
 *   - QB#19 zombie-free: every export has a real test caller in
 *     tests/orchestration/unified-state-thread.test.ts
 */

import { createHash } from "node:crypto";

// ── Event discriminated union ───────────────────────────────────────

/** Identifier shared by all events emitted within the same logical
 *  conversational turn. A turn typically spans turn-started -> N
 *  tool calls/results/decisions/errors/learnings -> turn-ended. */
export type TurnId = string;

/** Identifier paired across a tool-called -> tool-result handshake.
 *  Lets multiple in-flight tool calls within one turn be matched
 *  back to their results. */
export type CallId = string;

export type EventKind =
  | "turn-started"
  | "tool-called"
  | "tool-result"
  | "decision"
  | "error"
  | "learning"
  | "turn-ended"
  | "checkpoint";

export interface TurnStartedEvent {
  readonly kind: "turn-started";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly role: "user" | "assistant";
}

export interface ToolCalledEvent {
  readonly kind: "tool-called";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly toolName: string;
  readonly input: unknown;
  readonly callId: CallId;
}

export interface ToolResultEvent {
  readonly kind: "tool-result";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly callId: CallId;
  readonly result: unknown;
  readonly durationMs: number;
}

export interface DecisionEvent {
  readonly kind: "decision";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly what: string;
  readonly why: string;
  /** Considered alternatives that were rejected. Optional. */
  readonly alternatives?: readonly string[];
}

export interface ErrorEvent {
  readonly kind: "error";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly source: string;
  readonly message: string;
  readonly recoverable: boolean;
}

export interface LearningEvent {
  readonly kind: "learning";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly fact: string;
  /** Self-reported confidence in [0, 1]. */
  readonly confidence: number;
}

export interface TurnEndedEvent {
  readonly kind: "turn-ended";
  readonly ts: number;
  readonly turnId: TurnId;
  readonly summary?: string;
}

export interface CheckpointEvent {
  readonly kind: "checkpoint";
  readonly ts: number;
  readonly label: string;
  /** Deterministic content hash (sha256 hex) of the events that
   *  preceded this checkpoint. Identical prefix -> identical hash. */
  readonly hash: string;
}

export type Event =
  | TurnStartedEvent
  | ToolCalledEvent
  | ToolResultEvent
  | DecisionEvent
  | ErrorEvent
  | LearningEvent
  | TurnEndedEvent
  | CheckpointEvent;

// ── Thread interface ────────────────────────────────────────────────

export interface UnifiedStateThread {
  /** Globally unique thread id (caller-supplied or generated). */
  readonly threadId: string;
  /** Wall-clock ms when the thread was created. */
  readonly createdAt: number;
  /** Optional caller-supplied schema/version hint for forward-compat. */
  readonly version: number;
  /** The append-only event log. Frozen. */
  readonly events: readonly Event[];
}

export interface CreateThreadOpts {
  /** Optional explicit thread id. Defaults to a synthetic `thr_{ts}_{rand}`. */
  readonly threadId?: string;
  /** Defaults to Date.now(). Overridable for deterministic tests. */
  readonly createdAt?: number;
  /** Schema version. Defaults to 1. */
  readonly version?: number;
  /** Optional seed events to include at construction. */
  readonly initialEvents?: readonly Event[];
}

// ── Result type for honest error handling (QB#3) ────────────────────

export type DeserializeResult =
  | { readonly ok: true; readonly thread: UnifiedStateThread }
  | { readonly ok: false; readonly error: string };

// ── Helpers ─────────────────────────────────────────────────────────

const ALL_KINDS: readonly EventKind[] = [
  "turn-started",
  "tool-called",
  "tool-result",
  "decision",
  "error",
  "learning",
  "turn-ended",
  "checkpoint",
] as const;

function freezeEvent<E extends Event>(e: E): E {
  // Freeze nested structures we own. We don't deep-walk arbitrary
  // user payloads (e.g. tool input/result) — those are caller-owned
  // and may be intentionally mutable. We DO freeze the event record
  // itself + arrays we know belong to us (alternatives).
  if (e.kind === "decision" && e.alternatives) {
    Object.freeze(e.alternatives);
  }
  return Object.freeze(e);
}

function freezeThread(t: UnifiedStateThread): UnifiedStateThread {
  Object.freeze(t.events);
  return Object.freeze(t);
}

function genThreadId(now: number): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `thr_${now}_${rand}`;
}

/** Canonicalize an arbitrary JSON-compatible value with sorted keys.
 *  Used by the checkpoint hash so logically-equal threads with
 *  differently-ordered keys still produce the same digest. */
function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalStringify(v)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys.map((k) => JSON.stringify(k) + ":" + canonicalStringify(obj[k]));
  return "{" + parts.join(",") + "}";
}

/** Hash the prefix of events that precedes a (would-be) checkpoint.
 *  We exclude any existing checkpoint events from the input so that
 *  appending checkpoints doesn't perturb the hash of subsequent
 *  checkpoints — checkpoints index content, not other indexes. */
function hashEventPrefix(events: readonly Event[]): string {
  const business = events.filter((e) => e.kind !== "checkpoint");
  const json = canonicalStringify(business);
  return createHash("sha256").update(json).digest("hex");
}

// ── Constructor ─────────────────────────────────────────────────────

export function createThread(opts: CreateThreadOpts = {}): UnifiedStateThread {
  const now = opts.createdAt ?? Date.now();
  const seed = (opts.initialEvents ?? []).map(freezeEvent);
  const thread: UnifiedStateThread = {
    threadId: opts.threadId ?? genThreadId(now),
    createdAt: now,
    version: opts.version ?? 1,
    events: seed,
  };
  return freezeThread(thread);
}

// ── Append (immutable) ──────────────────────────────────────────────

export function appendEvent(thread: UnifiedStateThread, event: Event): UnifiedStateThread {
  const frozen = freezeEvent(event);
  const next: UnifiedStateThread = {
    threadId: thread.threadId,
    createdAt: thread.createdAt,
    version: thread.version,
    events: [...thread.events, frozen],
  };
  return freezeThread(next);
}

// ── Fork ────────────────────────────────────────────────────────────

/** Create a new thread that shares the prefix of `thread.events`
 *  up to (and including) `atEventIndex`, then diverges. The new
 *  thread gets a fresh threadId so it can be tracked independently.
 *
 *  - `atEventIndex` undefined => fork at the end (full copy).
 *  - `atEventIndex >= events.length` => clamp to events.length.
 *  - `atEventIndex < 0` => clamp to 0 (empty event log).
 *
 *  The forked thread's events are a new frozen array — appending to
 *  it does not affect the parent. */
export function forkThread(thread: UnifiedStateThread, atEventIndex?: number): UnifiedStateThread {
  const len = thread.events.length;
  const cut =
    atEventIndex === undefined ? len : Math.max(0, Math.min(len, Math.floor(atEventIndex)));
  const slice = thread.events.slice(0, cut);
  const next: UnifiedStateThread = {
    threadId: genThreadId(Date.now()),
    createdAt: thread.createdAt,
    version: thread.version,
    events: slice,
  };
  return freezeThread(next);
}

// ── Serialize / deserialize ─────────────────────────────────────────

interface SerializedShape {
  readonly threadId: string;
  readonly createdAt: number;
  readonly version: number;
  readonly events: readonly Event[];
}

export function serializeThread(thread: UnifiedStateThread): string {
  const shape: SerializedShape = {
    threadId: thread.threadId,
    createdAt: thread.createdAt,
    version: thread.version,
    events: thread.events,
  };
  return JSON.stringify(shape);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidEvent(raw: unknown): raw is Event {
  if (!isPlainObject(raw)) return false;
  const kind = raw.kind;
  if (typeof kind !== "string") return false;
  if (!ALL_KINDS.includes(kind as EventKind)) return false;
  if (typeof raw.ts !== "number" || !Number.isFinite(raw.ts)) return false;

  switch (kind) {
    case "turn-started":
      return typeof raw.turnId === "string" && (raw.role === "user" || raw.role === "assistant");
    case "tool-called":
      return (
        typeof raw.turnId === "string" &&
        typeof raw.toolName === "string" &&
        typeof raw.callId === "string" &&
        "input" in raw
      );
    case "tool-result":
      return (
        typeof raw.turnId === "string" &&
        typeof raw.callId === "string" &&
        typeof raw.durationMs === "number" &&
        "result" in raw
      );
    case "decision":
      return (
        typeof raw.turnId === "string" &&
        typeof raw.what === "string" &&
        typeof raw.why === "string" &&
        (raw.alternatives === undefined ||
          (Array.isArray(raw.alternatives) && raw.alternatives.every((a) => typeof a === "string")))
      );
    case "error":
      return (
        typeof raw.turnId === "string" &&
        typeof raw.source === "string" &&
        typeof raw.message === "string" &&
        typeof raw.recoverable === "boolean"
      );
    case "learning":
      return (
        typeof raw.turnId === "string" &&
        typeof raw.fact === "string" &&
        typeof raw.confidence === "number"
      );
    case "turn-ended":
      return (
        typeof raw.turnId === "string" &&
        (raw.summary === undefined || typeof raw.summary === "string")
      );
    case "checkpoint":
      return typeof raw.label === "string" && typeof raw.hash === "string";
    default:
      return false;
  }
}

export function deserializeThread(json: string): DeserializeResult {
  if (typeof json !== "string") {
    return { ok: false, error: "input is not a string" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    return {
      ok: false,
      error: `invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "root is not an object" };
  }
  if (typeof parsed.threadId !== "string") {
    return { ok: false, error: "missing or invalid threadId" };
  }
  if (typeof parsed.createdAt !== "number") {
    return { ok: false, error: "missing or invalid createdAt" };
  }
  if (typeof parsed.version !== "number") {
    return { ok: false, error: "missing or invalid version" };
  }
  if (!Array.isArray(parsed.events)) {
    return { ok: false, error: "missing or invalid events array" };
  }
  const events: Event[] = [];
  for (let i = 0; i < parsed.events.length; i++) {
    const e = parsed.events[i];
    if (!isValidEvent(e)) {
      return { ok: false, error: `invalid event at index ${i}` };
    }
    events.push(freezeEvent(e));
  }
  const thread: UnifiedStateThread = {
    threadId: parsed.threadId,
    createdAt: parsed.createdAt,
    version: parsed.version,
    events,
  };
  return { ok: true, thread: freezeThread(thread) };
}

// ── Query helpers ───────────────────────────────────────────────────

export function eventsByTurn(thread: UnifiedStateThread, turnId: TurnId): readonly Event[] {
  return thread.events.filter((e) => "turnId" in e && e.turnId === turnId);
}

export function lastEventOfKind<K extends EventKind>(
  thread: UnifiedStateThread,
  kind: K,
): Extract<Event, { kind: K }> | null {
  for (let i = thread.events.length - 1; i >= 0; i--) {
    const e = thread.events[i];
    if (e !== undefined && e.kind === kind) {
      return e as Extract<Event, { kind: K }>;
    }
  }
  return null;
}

export function countByKind(thread: UnifiedStateThread): Readonly<Record<EventKind, number>> {
  const counts: Record<EventKind, number> = {
    "turn-started": 0,
    "tool-called": 0,
    "tool-result": 0,
    decision: 0,
    error: 0,
    learning: 0,
    "turn-ended": 0,
    checkpoint: 0,
  };
  for (const e of thread.events) {
    counts[e.kind] += 1;
  }
  return Object.freeze(counts);
}

export function errorsForTurn(thread: UnifiedStateThread, turnId: TurnId): readonly ErrorEvent[] {
  const out: ErrorEvent[] = [];
  for (const e of thread.events) {
    if (e.kind === "error" && e.turnId === turnId) {
      out.push(e);
    }
  }
  return out;
}

export function decisionsAcross(thread: UnifiedStateThread): readonly DecisionEvent[] {
  return thread.events.filter((e): e is DecisionEvent => e.kind === "decision");
}

// ── Diff ────────────────────────────────────────────────────────────

export interface ThreadDiff {
  /** Number of leading events that are byte-equal between the two
   *  threads (using canonical JSON equality). Always >= 0 and <=
   *  min(a.events.length, b.events.length). */
  readonly commonPrefix: number;
  /** Indices into a.events and b.events where they first diverged.
   *  Equal to commonPrefix in both cases when the threads are
   *  identical up to the common-prefix length. */
  readonly divergences: {
    readonly a: number;
    readonly b: number;
  };
  /** True iff one thread is a prefix of the other (no divergence
   *  beyond the shorter thread's length). */
  readonly isPrefix: boolean;
}

export function diffThreads(a: UnifiedStateThread, b: UnifiedStateThread): ThreadDiff {
  const min = Math.min(a.events.length, b.events.length);
  let common = 0;
  for (let i = 0; i < min; i++) {
    const ea = canonicalStringify(a.events[i] as unknown);
    const eb = canonicalStringify(b.events[i] as unknown);
    if (ea === eb) {
      common += 1;
    } else {
      break;
    }
  }
  const isPrefix =
    common === min &&
    (a.events.length === b.events.length ||
      a.events.length === common ||
      b.events.length === common);
  return Object.freeze({
    commonPrefix: common,
    divergences: Object.freeze({ a: common, b: common }),
    isPrefix,
  });
}

// ── Checkpoint ──────────────────────────────────────────────────────

/** Append a checkpoint event whose `hash` is the deterministic
 *  sha256 of the canonical JSON of all PRECEDING non-checkpoint
 *  events. Two threads that have produced the same business+execution
 *  events (in the same order) will produce identical hashes here,
 *  even if their checkpoint cadence differs.
 *
 *  Caller may supply an explicit `ts` for deterministic tests. */
export function appendCheckpoint(
  thread: UnifiedStateThread,
  label: string,
  ts?: number,
): UnifiedStateThread {
  const hash = hashEventPrefix(thread.events);
  const event: CheckpointEvent = {
    kind: "checkpoint",
    ts: ts ?? Date.now(),
    label,
    hash,
  };
  return appendEvent(thread, event);
}

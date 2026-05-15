/**
 * Agentmemory event taxonomy — ported from rohitg00/agentmemory's hook engine
 * (plugin/hooks/hooks.json + src/hooks/*.ts).
 *
 * WHAT: The canonical 12-event schema that a hook engine emits to a memory
 *   backend. Each event is a discriminated union over the `event` field, so
 *   the receiver can fan out per-type handlers with full type safety.
 *
 * WHY: We're not porting the agentmemory backend (HTTP endpoints, REST
 *   client, image-data extraction) — those are integration-specific and
 *   live in a follow-up. What's portable today is the *taxonomy* itself:
 *   the 12 canonical event names plus the per-event payload shape. Pinning
 *   the schema in WOTANN now lets the hook engine, the memory backend, and
 *   any future plugins all speak the same vocabulary.
 *
 * WHERE: The hook engine emits these events; consumers (memory store,
 *   audit log, telemetry) subscribe. The TypeScript discriminated union
 *   lets a single switch statement cover every event type with exhaustive
 *   checking.
 *
 * HOW: `AGENTMEMORY_EVENT_TYPES` is a const tuple of the 12 strings,
 *   `AgentMemoryEventType` is its string-literal union, and
 *   `AgentMemoryEvent<T>` is the per-event payload shape keyed by `event`.
 *   `isAgentMemoryEvent` is a structural type guard for runtime validation
 *   (boundary use only — internal code should rely on the static union).
 *   `serializeEvent` produces a JSON string with sorted keys so identical
 *   events hash identically — useful for dedup and audit.
 *
 * NOTE: The user-spec deviates from the upstream taxonomy in one place:
 *   we expose `diagnostics` instead of `notification`. The intent is to
 *   reserve a generic "engine emitted a diagnostic" channel; the upstream
 *   `notification` carried Claude Code permission prompts specifically,
 *   which doesn't generalise. The 11 other events match the upstream 1:1.
 */

/** The 12 canonical event names, in the order they appear in the hook flow. */
export const AGENTMEMORY_EVENT_TYPES = [
  "pre-tool-use",
  "post-tool-use",
  "post-tool-failure",
  "pre-compact",
  "prompt-submit",
  "session-start",
  "session-end",
  "stop",
  "subagent-start",
  "subagent-stop",
  "task-completed",
  "diagnostics",
] as const;

/** String-literal union over the 12 canonical event names. */
export type AgentMemoryEventType = (typeof AGENTMEMORY_EVENT_TYPES)[number];

/* -------------------------------------------------------------------------
 * Per-event payload shapes.
 *
 * Each `<event>Payload` is the shape of the payload for that event,
 * NOT counting the `event` discriminator (added by `AgentMemoryEvent`).
 * Fields mirror the upstream agentmemory hooks closely so the backend port
 * (follow-up) can adopt them verbatim.
 *
 * Common fields across all events: `sessionId` (mandatory) and the optional
 * `cwd` / `timestamp` (epoch ms, set by the engine if absent).
 * ------------------------------------------------------------------------- */

interface BaseEventFields {
  readonly sessionId: string;
  readonly cwd?: string;
  readonly timestamp?: number;
}

export interface PreToolUsePayload extends BaseEventFields {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface PostToolUsePayload extends BaseEventFields {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly output: unknown;
}

export interface PostToolFailurePayload extends BaseEventFields {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly error: string;
}

export interface PreCompactPayload extends BaseEventFields {
  readonly tokensUsed?: number;
  readonly tokensWindow?: number;
}

export interface PromptSubmitPayload extends BaseEventFields {
  readonly prompt: string;
}

export interface SessionStartPayload extends BaseEventFields {
  readonly entrypoint?: string;
}

export interface SessionEndPayload extends BaseEventFields {
  readonly reason?: string;
}

export interface StopPayload extends BaseEventFields {
  readonly lastAssistantMessage?: string;
}

export interface SubagentStartPayload extends BaseEventFields {
  readonly agentId: string;
  readonly agentType?: string;
}

export interface SubagentStopPayload extends BaseEventFields {
  readonly agentId: string;
  readonly agentType?: string;
  readonly lastMessage?: string;
}

export interface TaskCompletedPayload extends BaseEventFields {
  readonly taskId: string;
  readonly taskSubject?: string;
  readonly taskDescription?: string;
  readonly teammateName?: string;
  readonly teamName?: string;
}

export interface DiagnosticsPayload extends BaseEventFields {
  /** Diagnostic level — info / warn / error. Free string to keep flexibility. */
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * Lookup table: maps each event name to its payload shape. Used internally
 * to derive `AgentMemoryEvent<T>`; not intended for direct consumer use.
 */
interface PayloadMap {
  readonly "pre-tool-use": PreToolUsePayload;
  readonly "post-tool-use": PostToolUsePayload;
  readonly "post-tool-failure": PostToolFailurePayload;
  readonly "pre-compact": PreCompactPayload;
  readonly "prompt-submit": PromptSubmitPayload;
  readonly "session-start": SessionStartPayload;
  readonly "session-end": SessionEndPayload;
  readonly stop: StopPayload;
  readonly "subagent-start": SubagentStartPayload;
  readonly "subagent-stop": SubagentStopPayload;
  readonly "task-completed": TaskCompletedPayload;
  readonly diagnostics: DiagnosticsPayload;
}

/**
 * The discriminated union: an `AgentMemoryEvent<T>` is the payload for
 * event type `T` plus an `event: T` tag. Default `T` is the full union.
 *
 * Use a `switch (e.event)` over `e: AgentMemoryEvent<AgentMemoryEventType>`
 * to dispatch — TypeScript narrows the payload type per arm automatically.
 */
export type AgentMemoryEvent<T extends AgentMemoryEventType = AgentMemoryEventType> =
  T extends AgentMemoryEventType ? { readonly event: T } & PayloadMap[T] : never;

/**
 * Type guard: structurally verifies that `x` is an `AgentMemoryEvent`.
 *
 * The check confirms (a) it's an object, (b) `x.event` is one of the 12
 * canonical names, and (c) `x.sessionId` is a string. Per-event field
 * presence is NOT validated — that's the consumer's job once it knows the
 * variant. Keeps this guard cheap for boundary checks.
 */
export function isAgentMemoryEvent(x: unknown): x is AgentMemoryEvent {
  if (typeof x !== "object" || x === null) return false;
  const obj = x as { event?: unknown; sessionId?: unknown };
  if (typeof obj.event !== "string") return false;
  if (typeof obj.sessionId !== "string") return false;
  return (AGENTMEMORY_EVENT_TYPES as readonly string[]).includes(obj.event);
}

/**
 * Serialise an event to JSON with stable key order so identical events
 * hash to identical strings. Useful for dedup, replay, and audit logs.
 *
 * Sorting is lexicographic over top-level keys; nested objects keep their
 * insertion order (deep sorting is rarely worth the cost — most nested
 * payloads here are tool args, which the caller already produced in some
 * canonical form).
 */
export function serializeEvent(e: AgentMemoryEvent): string {
  const sortedKeys = Object.keys(e).sort();
  const ordered: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    ordered[k] = (e as unknown as Record<string, unknown>)[k];
  }
  return JSON.stringify(ordered);
}

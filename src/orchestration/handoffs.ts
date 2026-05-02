/**
 * Typed agent handoffs — port of OpenAI Agents SDK's "handoff" primitive
 * (see https://github.com/openai/openai-agents-python/blob/main/docs/handoffs.md).
 *
 * WHAT
 *   A pure-logic layer that lets an agent transfer control to another
 *   agent with a TYPED payload and a WHY (the reason for the handoff).
 *   Supports an optional input filter so the receiving agent gets a
 *   curated view of the upstream conversation, plus an optional
 *   on-handoff callback for observability/telemetry.
 *
 * WHY
 *   WOTANN already has Coordinator (phased DAG) and Cowork (disjoint
 *   scope fan-out), but no first-class control-transfer between named
 *   agents with a typed reason channel. Handoffs are the missing
 *   primitive for "router → specialist → router → specialist" chains
 *   that the OpenAI SDK popularized.
 *
 * QUALITY BARS
 *   QB #6  honest failure envelopes — `executeHandoff` returns a
 *          discriminated union; a thrown handler becomes
 *          `{ ok: false, error }`, never a rejected promise.
 *   QB #7  zero module-level state — every function is pure on its
 *          arguments. The registry is an explicit value object the
 *          caller threads through.
 *   QB #13 zero `process.env` reads — clock injected via `now`.
 *
 * NOTES
 *   This is a runtime PRIMITIVE, not a wiring. Callers (e.g. a future
 *   coordinator-driven router) plug agents in by providing an
 *   `AgentExecutor` that knows how to actually run an agent. The
 *   primitive itself is provider-agnostic.
 */

// ── Types ─────────────────────────────────────────────────

/** A message in the conversation history a handoff might carry. */
export interface HandoffMessage {
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly content: string;
}

/** A typed reason explaining WHY one agent is handing off to another. */
export interface HandoffReason {
  readonly category: "specialist" | "fallback" | "escalation" | "router";
  readonly summary: string;
}

/** The full request to transfer control to another agent. */
export interface HandoffRequest<TPayload = unknown> {
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly reason: HandoffReason;
  readonly payload: TPayload;
  readonly history: readonly HandoffMessage[];
  readonly correlationId: string;
}

/** A registered agent capable of receiving a handoff. */
export interface HandoffAgent<TPayload = unknown, TResult = unknown> {
  readonly id: string;
  readonly description: string;
  readonly handler: (
    payload: TPayload,
    history: readonly HandoffMessage[],
    reason: HandoffReason,
  ) => Promise<TResult> | TResult;
  /**
   * Optional pre-handler filter that lets the receiving agent reshape
   * the upstream history (e.g. drop tool messages, inject a system
   * preamble). Pure on its inputs.
   */
  readonly inputFilter?: (history: readonly HandoffMessage[]) => readonly HandoffMessage[];
}

/** Observability hook fired before a handoff handler runs. */
export type HandoffObserver = (
  request: HandoffRequest,
  filteredHistory: readonly HandoffMessage[],
) => void;

/** Result envelope — discriminated union; never throws. */
export type HandoffOutcome<TResult = unknown> =
  | {
      readonly ok: true;
      readonly toAgentId: string;
      readonly result: TResult;
      readonly durationMs: number;
      readonly correlationId: string;
    }
  | {
      readonly ok: false;
      readonly toAgentId: string;
      readonly error: string;
      readonly durationMs: number;
      readonly correlationId: string;
    };

/** Immutable agent registry. */
export interface HandoffRegistry {
  readonly agents: ReadonlyMap<string, HandoffAgent>;
}

// ── Registry helpers (immutable) ─────────────────────────

/** Build a fresh registry from a list of agents. Duplicate ids throw. */
export function createRegistry(agents: readonly HandoffAgent[]): HandoffRegistry {
  const map = new Map<string, HandoffAgent>();
  for (const agent of agents) {
    if (map.has(agent.id)) {
      throw new Error(`Duplicate handoff agent id: ${agent.id}`);
    }
    map.set(agent.id, agent);
  }
  return { agents: map };
}

/**
 * Return a NEW registry with the agent added. Throws if id already
 * exists. Immutable: the input registry is unchanged.
 */
export function registerAgent(registry: HandoffRegistry, agent: HandoffAgent): HandoffRegistry {
  if (registry.agents.has(agent.id)) {
    throw new Error(`Handoff agent already registered: ${agent.id}`);
  }
  const next = new Map(registry.agents);
  next.set(agent.id, agent);
  return { agents: next };
}

/** Return a NEW registry with the agent removed. Missing id is a no-op. */
export function removeAgent(registry: HandoffRegistry, agentId: string): HandoffRegistry {
  if (!registry.agents.has(agentId)) {
    return registry;
  }
  const next = new Map(registry.agents);
  next.delete(agentId);
  return { agents: next };
}

/** List all registered agent ids in insertion order. */
export function listAgentIds(registry: HandoffRegistry): readonly string[] {
  return Array.from(registry.agents.keys());
}

// ── Execution ────────────────────────────────────────────

export interface ExecuteHandoffOptions {
  /** Clock injection — defaults to `Date.now`. */
  readonly now?: () => number;
  /** Pre-handler observer (telemetry). */
  readonly observer?: HandoffObserver;
}

/**
 * Execute a handoff request against the registry. Always resolves with
 * a `HandoffOutcome`; never rejects. Honest failure envelope per QB #6.
 */
export async function executeHandoff<TPayload, TResult>(
  registry: HandoffRegistry,
  request: HandoffRequest<TPayload>,
  options: ExecuteHandoffOptions = {},
): Promise<HandoffOutcome<TResult>> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const target = registry.agents.get(request.toAgentId) as
    | HandoffAgent<TPayload, TResult>
    | undefined;

  if (!target) {
    return {
      ok: false,
      toAgentId: request.toAgentId,
      error: `Unknown handoff target: ${request.toAgentId}`,
      durationMs: 0,
      correlationId: request.correlationId,
    };
  }

  if (request.fromAgentId === request.toAgentId) {
    return {
      ok: false,
      toAgentId: request.toAgentId,
      error: `Self-handoff rejected: ${request.fromAgentId}`,
      durationMs: 0,
      correlationId: request.correlationId,
    };
  }

  const filtered = target.inputFilter ? target.inputFilter(request.history) : request.history;

  if (options.observer) {
    try {
      options.observer(request, filtered);
    } catch {
      // Observer errors must not break the handoff path.
    }
  }

  try {
    const result = await target.handler(request.payload, filtered, request.reason);
    return {
      ok: true,
      toAgentId: request.toAgentId,
      result,
      durationMs: now() - startedAt,
      correlationId: request.correlationId,
    };
  } catch (err) {
    return {
      ok: false,
      toAgentId: request.toAgentId,
      error: err instanceof Error ? err.message : String(err),
      durationMs: now() - startedAt,
      correlationId: request.correlationId,
    };
  }
}

// ── Convenience constructors ─────────────────────────────

/**
 * Common input-filter recipe: drop all tool messages and keep only
 * user/assistant/system content. Useful when the receiving specialist
 * doesn't need the upstream tool-call trace.
 */
export function dropToolMessages(history: readonly HandoffMessage[]): readonly HandoffMessage[] {
  return history.filter((m) => m.role !== "tool");
}

/**
 * Common input-filter recipe: keep only the last N messages.
 * Returns the input unchanged if `n >= history.length`.
 */
export function lastN(
  n: number,
): (history: readonly HandoffMessage[]) => readonly HandoffMessage[] {
  if (n < 0) {
    throw new Error(`lastN requires n >= 0, got ${n}`);
  }
  return (history) => (n >= history.length ? history : history.slice(-n));
}

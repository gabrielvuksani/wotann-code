/**
 * Swarm minimal-handoff — port of the OpenAI Swarm
 * (https://github.com/openai/swarm) "tiny" handoff primitive.
 *
 * WHAT
 *   The smallest possible agent-to-agent transfer of control: take an
 *   `agentA` that produced a partial result and a typed `context`, hand
 *   off to `agentB`. No registry, no observer, no orchestrator, no
 *   filter — just `(from, to, context) -> result`.
 *
 * WHY (distinct from src/orchestration/handoffs.ts)
 *   `handoffs.ts` is the production-grade port of the OpenAI Agents SDK
 *   handoff primitive: registry, observer, input-filter recipes,
 *   discriminated-union outcomes. This module is the OPPOSITE — the
 *   stripped-down "Swarm" shape that fits in <100 LOC and serves as the
 *   pedagogical base case. It exists so we can show "here is the simplest
 *   thing that could possibly work" without dragging in the full registry.
 *
 * QUALITY BARS
 *   QB #6  honest envelopes — `handoff` returns a discriminated union;
 *          a thrown handler becomes `{ ok: false, error }`, never a
 *          rejected promise.
 *   QB #7  zero module-level state — every function is pure on its
 *          arguments.
 *   QB #13 zero `process.env` reads.
 */

// ── Types ─────────────────────────────────────────────────

/** A minimal swarm agent — id, instructions, async handler. */
export interface SwarmAgent<TContext = unknown, TResult = unknown> {
  readonly id: string;
  readonly instructions: string;
  readonly handler: (ctx: TContext) => Promise<TResult> | TResult;
}

/**
 * Outcome of a single handoff. Discriminated union; the function never
 * throws or rejects. `from` is preserved so audit logs can reconstruct
 * the chain without external state.
 */
export type SwarmHandoffOutcome<TResult = unknown> =
  | {
      readonly ok: true;
      readonly from: string;
      readonly to: string;
      readonly result: TResult;
    }
  | {
      readonly ok: false;
      readonly from: string;
      readonly to: string;
      readonly error: string;
    };

// ── Core primitive ────────────────────────────────────────

/**
 * Hand off control from `agentA` to `agentB` carrying a typed `context`.
 * No history filter, no observer, no telemetry — that's the point.
 *
 * Self-handoffs (`agentA.id === agentB.id`) are rejected as a smell;
 * if you really want a self-loop, call `agentA.handler(context)` directly.
 */
export async function handoff<TContext, TResult>(
  agentA: SwarmAgent<TContext, unknown>,
  agentB: SwarmAgent<TContext, TResult>,
  context: TContext,
): Promise<SwarmHandoffOutcome<TResult>> {
  if (agentA.id === agentB.id) {
    return {
      ok: false,
      from: agentA.id,
      to: agentB.id,
      error: `Self-handoff rejected: ${agentA.id}`,
    };
  }

  try {
    const result = await agentB.handler(context);
    return { ok: true, from: agentA.id, to: agentB.id, result };
  } catch (err) {
    return {
      ok: false,
      from: agentA.id,
      to: agentB.id,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Chain a sequence of handoffs A -> B -> C -> ..., threading the result
 * of each as the context for the next. Stops at the first failure.
 *
 * Pure on its arguments; no shared state across calls.
 */
export async function chainHandoffs<TContext>(
  agents: readonly SwarmAgent<TContext, TContext>[],
  initialContext: TContext,
): Promise<SwarmHandoffOutcome<TContext>> {
  if (agents.length < 2) {
    return {
      ok: false,
      from: agents[0]?.id ?? "<empty>",
      to: agents[0]?.id ?? "<empty>",
      error: "chainHandoffs requires at least 2 agents",
    };
  }

  let ctx: TContext = initialContext;
  for (let i = 1; i < agents.length; i++) {
    const fromAgent = agents[i - 1];
    const toAgent = agents[i];
    if (!fromAgent || !toAgent) {
      // Defensive — `noUncheckedIndexedAccess` requires this guard.
      return {
        ok: false,
        from: "<unknown>",
        to: "<unknown>",
        error: `Missing agent at index ${i}`,
      };
    }
    const out = await handoff<TContext, TContext>(fromAgent, toAgent, ctx);
    if (!out.ok) {
      return out;
    }
    ctx = out.result;
  }

  // Unreachable when length >= 2 because the loop always runs at least
  // once and either returns or sets ctx. The final ctx came from the
  // last handoff's success branch.
  const last = agents[agents.length - 1];
  return {
    ok: true,
    from: agents[agents.length - 2]?.id ?? "<unknown>",
    to: last?.id ?? "<unknown>",
    result: ctx,
  };
}

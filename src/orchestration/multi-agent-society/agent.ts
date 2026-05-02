/**
 * Society Agent — single agent with memory, plans, and relationships.
 *
 * Inspired by joonspk-research/generative_agents (Smallville). NOT a real
 * persona generator. Used internally to simulate multi-agent interaction
 * patterns (handoffs, message-passing, coordination loops) for testing
 * WOTANN's orchestration layer without burning provider tokens.
 *
 * Quality bars:
 *   QB #6  honest stubs — no LLM provided → deterministic plan/dialog from
 *          a fixture function. Never fakes "thinking".
 *   QB #7  per-call state — every Agent owns its own memory; no globals.
 *   QB #14 verification — agent.test.ts covers construction, addMemory,
 *          plan, relationships, fixture-determinism.
 */

// ── Types ──────────────────────────────────────────────

/** A timestamped memory entry stored by an agent. */
export interface MemoryEntry {
  readonly tickAdded: number;
  readonly content: string;
  readonly importance: number; // 0-1
}

/** A relationship snapshot — agentId → affinity (-1 hostile … 1 friendly). */
export interface RelationshipMap {
  readonly [agentId: string]: number;
}

/** Output of an agent's planning step. */
export interface PlanStep {
  readonly tick: number;
  readonly action: string;
  readonly target?: string;
}

/** Provider-agnostic LLM hook. Returns plan-text deterministically when omitted. */
export type AgentReasoner = (input: ReasonerInput) => Promise<string>;

export interface ReasonerInput {
  readonly agentId: string;
  readonly traits: readonly string[];
  readonly recentMemory: readonly MemoryEntry[];
  readonly worldDescription: string;
  readonly tick: number;
}

export interface AgentConfig {
  readonly id: string;
  readonly traits: readonly string[];
  readonly reasoner?: AgentReasoner;
  readonly initialMemory?: readonly MemoryEntry[];
  readonly initialRelationships?: RelationshipMap;
  readonly initialPlan?: readonly PlanStep[];
}

export interface AgentSnapshot {
  readonly id: string;
  readonly traits: readonly string[];
  readonly memory: readonly MemoryEntry[];
  readonly relationships: RelationshipMap;
  readonly plan: readonly PlanStep[];
}

// ── Constants ──────────────────────────────────────────

const RECENT_MEMORY_WINDOW = 5;
const MAX_TRAIT_LEN = 64;

// ── Agent ──────────────────────────────────────────────

/**
 * Society Agent — encapsulates immutable identity (id, traits) and
 * append-only memory. Mutation goes through {@link withMemory},
 * {@link withRelationship}, and {@link withPlanStep}, each returning a
 * fresh snapshot. Pure-data: easy to serialize, cheap to deep-copy.
 */
export class SocietyAgent {
  readonly id: string;
  readonly traits: readonly string[];
  readonly reasoner: AgentReasoner;
  private readonly _memory: readonly MemoryEntry[];
  private readonly _relationships: RelationshipMap;
  private readonly _plan: readonly PlanStep[];

  constructor(config: AgentConfig) {
    if (typeof config.id !== "string" || config.id.length === 0) {
      throw new Error("agent: id must be non-empty string");
    }
    for (const t of config.traits) {
      if (typeof t !== "string" || t.length === 0 || t.length > MAX_TRAIT_LEN) {
        throw new Error(`agent: bad trait "${t}" (must be 1-${MAX_TRAIT_LEN} chars)`);
      }
    }
    this.id = config.id;
    this.traits = Object.freeze([...config.traits]);
    this.reasoner = config.reasoner ?? defaultReasoner;
    this._memory = Object.freeze([...(config.initialMemory ?? [])]);
    this._relationships = Object.freeze({ ...(config.initialRelationships ?? {}) });
    this._plan = Object.freeze([...(config.initialPlan ?? [])]);
  }

  get memory(): readonly MemoryEntry[] {
    return this._memory;
  }

  get relationships(): RelationshipMap {
    return this._relationships;
  }

  get plan(): readonly PlanStep[] {
    return this._plan;
  }

  /** Append a memory; returns a NEW agent (immutable). */
  withMemory(entry: MemoryEntry): SocietyAgent {
    if (!Number.isFinite(entry.tickAdded) || entry.tickAdded < 0) {
      throw new Error(`agent: tickAdded must be >= 0, got ${entry.tickAdded}`);
    }
    if (entry.importance < 0 || entry.importance > 1) {
      throw new Error(`agent: importance must be in [0,1], got ${entry.importance}`);
    }
    return cloneWith(this, {
      memory: Object.freeze([...this._memory, Object.freeze(entry)]),
    });
  }

  /** Update relationship affinity for another agent. Returns NEW agent. */
  withRelationship(otherId: string, affinity: number): SocietyAgent {
    if (otherId === this.id) {
      throw new Error("agent: cannot have a relationship with self");
    }
    if (affinity < -1 || affinity > 1) {
      throw new Error(`agent: affinity must be in [-1,1], got ${affinity}`);
    }
    return cloneWith(this, {
      relationships: Object.freeze({ ...this._relationships, [otherId]: affinity }),
    });
  }

  /** Append a plan step. Returns NEW agent. */
  withPlanStep(step: PlanStep): SocietyAgent {
    return cloneWith(this, { plan: Object.freeze([...this._plan, Object.freeze(step)]) });
  }

  /**
   * Run the reasoner over the recent memory window + world snapshot
   * to produce an action string. Returns deterministic output when
   * the agent's reasoner is the default fixture.
   */
  async reason(worldDescription: string, tick: number): Promise<string> {
    const recent = this._memory.slice(-RECENT_MEMORY_WINDOW);
    return this.reasoner({
      agentId: this.id,
      traits: this.traits,
      recentMemory: recent,
      worldDescription,
      tick,
    });
  }

  /** Read-only structured view, safe to JSON-stringify. */
  snapshot(): AgentSnapshot {
    return Object.freeze({
      id: this.id,
      traits: this.traits,
      memory: this._memory,
      relationships: this._relationships,
      plan: this._plan,
    });
  }
}

// ── Internals ──────────────────────────────────────────

interface AgentInternals {
  memory: readonly MemoryEntry[];
  relationships: RelationshipMap;
  plan: readonly PlanStep[];
}

function cloneWith(agent: SocietyAgent, patch: Partial<AgentInternals>): SocietyAgent {
  return new SocietyAgent({
    id: agent.id,
    traits: agent.traits,
    reasoner: agent.reasoner,
    initialMemory: patch.memory ?? agent.memory,
    initialRelationships: patch.relationships ?? agent.relationships,
    initialPlan: patch.plan ?? agent.plan,
  });
}

/**
 * Deterministic fixture reasoner. Output is a stable string derived from
 * id + traits + tick + first recent-memory entry, so test runs are
 * reproducible without burning provider tokens.
 */
async function defaultReasoner(input: ReasonerInput): Promise<string> {
  const traitTag = input.traits[0] ?? "neutral";
  const head = input.recentMemory[0];
  const recentTag = head !== undefined ? head.content.slice(0, 24) : "blank";
  return `[fixture/${input.agentId}/t=${input.tick}/${traitTag}] ${recentTag}`;
}

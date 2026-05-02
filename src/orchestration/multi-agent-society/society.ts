/**
 * Society — multi-agent simulation framework.
 *
 * Inspired by joonspk-research/generative_agents (Smallville). Hosts a
 * fixed roster of {@link SocietyAgent} instances and ticks them
 * deterministically against a shared {@link World}. Each tick:
 *   1. The world's tick counter advances.
 *   2. Every agent's reasoner is invoked (parallelism would break
 *      determinism — we run sequentially in id-sorted order).
 *   3. Each agent's output is appended to its plan as a PlanStep.
 *   4. Agents perceive prior tick's messages via the World snapshot.
 *
 * Determinism: same seed + same agents + same reasoner → same ticks.
 * Provider-agnostic: callers inject a per-agent reasoner; if none
 * supplied, the deterministic fixture from agent.ts is used.
 *
 * NOT a real-world simulator. NOT for behavioral predictions about
 * humans. Used internally to test multi-agent coordination patterns.
 */

import { SocietyAgent } from "./agent.js";
import { makeWorld, tickAdvance, withMessage, type World, type WorldMessage } from "./world.js";

// ── Types ──────────────────────────────────────────────

export interface SocietyConfig {
  readonly seed: number;
  readonly worldDescription?: string;
  readonly agents: readonly SocietyAgent[];
}

export interface TickResult {
  readonly tick: number;
  readonly outputs: readonly TickOutput[];
}

export interface TickOutput {
  readonly agentId: string;
  readonly action: string;
}

export interface SocietySnapshot {
  readonly world: World;
  readonly agents: readonly SocietyAgent[];
}

// ── Society ────────────────────────────────────────────

/**
 * Stateful Society — owns a World value + agent roster. Each call to
 * {@link tick} advances the world and runs every agent. Returns a tick
 * record; callers can call {@link snapshot} for a JSON-safe view at any
 * time.
 */
export class Society {
  private _world: World;
  private _agents: readonly SocietyAgent[];

  constructor(config: SocietyConfig) {
    if (!Array.isArray(config.agents) || config.agents.length === 0) {
      throw new Error("society: must include at least one agent");
    }
    const seenIds = new Set<string>();
    for (const a of config.agents) {
      if (seenIds.has(a.id)) {
        throw new Error(`society: duplicate agent id "${a.id}"`);
      }
      seenIds.add(a.id);
    }
    const initial: { seed: number; description?: string } = { seed: config.seed };
    if (config.worldDescription !== undefined) {
      initial.description = config.worldDescription;
    }
    this._world = makeWorld(initial);
    // Sort by id for deterministic ordering.
    const sorted = [...config.agents].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this._agents = Object.freeze(sorted);
  }

  /** Advance one simulated tick. Each agent reasons, plan grows. */
  async tick(): Promise<TickResult> {
    this._world = tickAdvance(this._world);
    const outputs: TickOutput[] = [];
    const nextAgents: SocietyAgent[] = [];
    for (const agent of this._agents) {
      const action = await agent.reason(this._world.description, this._world.tick);
      const planStep = { tick: this._world.tick, action };
      const updated = agent.withPlanStep(planStep);
      nextAgents.push(updated);
      outputs.push(Object.freeze({ agentId: agent.id, action }));
    }
    this._agents = Object.freeze(nextAgents);
    return Object.freeze({ tick: this._world.tick, outputs: Object.freeze(outputs) });
  }

  /** Run N ticks sequentially. Returns the final TickResult. */
  async run(ticks: number): Promise<TickResult> {
    if (!Number.isInteger(ticks) || ticks < 0) {
      throw new Error(`society: ticks must be non-negative integer, got ${ticks}`);
    }
    let last: TickResult = Object.freeze({
      tick: this._world.tick,
      outputs: Object.freeze<TickOutput[]>([]),
    });
    for (let i = 0; i < ticks; i++) {
      last = await this.tick();
    }
    return last;
  }

  /**
   * Inject a message into the World — typically used to seed an agent
   * conversation before the first tick. Determinism preserved.
   */
  emit(message: WorldMessage): void {
    this._world = withMessage(this._world, message);
  }

  /** Read-only view of the current world. */
  get world(): World {
    return this._world;
  }

  /** Read-only view of the agent roster. */
  get agents(): readonly SocietyAgent[] {
    return this._agents;
  }

  /** Find an agent by id. Returns null when missing. */
  findAgent(id: string): SocietyAgent | null {
    return this._agents.find((a) => a.id === id) ?? null;
  }

  /** JSON-safe snapshot. */
  snapshot(): SocietySnapshot {
    return Object.freeze({
      world: this._world,
      agents: this._agents,
    });
  }
}

/**
 * Convenience constructor — same signature as `new Society(...)` but
 * matches the functional style used elsewhere (makeSeries, makeWorld).
 */
export function createSociety(config: SocietyConfig): Society {
  return new Society(config);
}

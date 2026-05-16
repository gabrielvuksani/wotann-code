/**
 * Agent Hierarchy Limiter -- prevents cascading agent failures by enforcing
 * a maximum hierarchy depth. Inspired by Perplexity's 2-level agent model
 * (parent + children only, no grandchildren).
 *
 * Without depth limits, agents spawning agents can create exponential
 * resource consumption and cascading failures. This module enforces a strict
 * ceiling on nesting depth and tracks the full agent tree.
 *
 * Default max depth: 2 (root at depth 0, children at depth 1).
 *
 * SocietyBackedHierarchy (below) wires this gate together with the
 * `multi-agent-society/society.ts` simulator and the
 * `generative-agents-deep/observation-stream.ts` memory-augmented feed so
 * spawned agents share a deterministic World + memory pool.
 */

import { Society, type SocietyConfig, type TickResult } from "./multi-agent-society/society.js";
import {
  SocietyAgent,
  type AgentConfig as SocietyAgentConfig,
} from "./multi-agent-society/agent.js";
import {
  ingest,
  retrieve,
  type Observation,
  type MemoryRecord,
  type RetrievalQuery,
  type RetrievalResult,
} from "./generative-agents-deep/observation-stream.js";

// Squad routing (multica-pattern). Re-exported here so agent-hierarchy
// callers can treat `routeToSquad` as part of the hierarchy surface
// without learning a new import path.
export { routeToSquad, createSquad, SquadStore } from "./squads.js";
export type { Squad, AgentId as SquadAgentId, LeaderFn } from "./squads.js";

// -- Types -------------------------------------------------------------------

export type AgentStatus = "pending" | "running" | "completed" | "failed";

export interface AgentNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly taskDescription: string;
  readonly status: AgentStatus;
  readonly startedAt: number;
  readonly childIds: readonly string[];
}

// -- Internal mutable type ---------------------------------------------------

interface MutableAgentNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly taskDescription: string;
  status: AgentStatus;
  readonly startedAt: number;
  childIds: string[];
}

function toReadonly(node: MutableAgentNode): AgentNode {
  return {
    id: node.id,
    parentId: node.parentId,
    depth: node.depth,
    taskDescription: node.taskDescription,
    status: node.status,
    startedAt: node.startedAt,
    childIds: [...node.childIds],
  };
}

// -- Implementation ----------------------------------------------------------

export class AgentHierarchyManager {
  private readonly maxDepth: number;
  private readonly nodes: Map<string, MutableAgentNode> = new Map();

  constructor(maxDepth: number = 2) {
    if (maxDepth < 1) {
      throw new Error(`maxDepth must be >= 1, got ${maxDepth}`);
    }
    this.maxDepth = maxDepth;
  }

  /**
   * Register a new agent in the hierarchy.
   * Throws if adding this agent would exceed the max depth.
   */
  registerAgent(id: string, parentId: string | null, task: string): AgentNode {
    if (this.nodes.has(id)) {
      throw new Error(`Agent "${id}" is already registered`);
    }

    let depth = 0;

    if (parentId !== null) {
      const parent = this.nodes.get(parentId);
      if (!parent) {
        throw new Error(`Parent agent "${parentId}" not found`);
      }

      depth = parent.depth + 1;

      if (depth >= this.maxDepth) {
        throw new Error(
          `Cannot spawn child at depth ${depth}: max depth is ${this.maxDepth}. ` +
            `Agent "${parentId}" at depth ${parent.depth} cannot have children.`,
        );
      }

      // Record this child in the parent
      parent.childIds.push(id);
    }

    const node: MutableAgentNode = {
      id,
      parentId,
      depth,
      taskDescription: task,
      status: "pending",
      startedAt: Date.now(),
      childIds: [],
    };

    this.nodes.set(id, node);
    return toReadonly(node);
  }

  /**
   * Check whether a given parent agent is allowed to spawn a child.
   */
  canSpawnChild(parentId: string): boolean {
    const parent = this.nodes.get(parentId);
    if (!parent) return false;
    return parent.depth + 1 < this.maxDepth;
  }

  /**
   * Get the full hierarchy as an immutable array.
   */
  getTree(): readonly AgentNode[] {
    return [...this.nodes.values()].map(toReadonly);
  }

  /**
   * Get all agents at a specific depth.
   */
  getAtDepth(depth: number): readonly AgentNode[] {
    return [...this.nodes.values()].filter((n) => n.depth === depth).map(toReadonly);
  }

  /**
   * Update an agent's status.
   */
  updateStatus(id: string, status: AgentStatus): void {
    const node = this.nodes.get(id);
    if (!node) {
      throw new Error(`Agent "${id}" not found`);
    }
    node.status = status;
  }

  /**
   * Get the count of active (pending or running) agents.
   */
  getActiveCount(): number {
    let count = 0;
    for (const node of this.nodes.values()) {
      if (node.status === "pending" || node.status === "running") {
        count++;
      }
    }
    return count;
  }

  /**
   * Get a single agent by ID.
   */
  getAgent(id: string): AgentNode | null {
    const node = this.nodes.get(id);
    return node ? toReadonly(node) : null;
  }

  /**
   * Get the configured max depth.
   */
  getMaxDepth(): number {
    return this.maxDepth;
  }

  /**
   * Get all children of a given agent.
   */
  getChildren(parentId: string): readonly AgentNode[] {
    const parent = this.nodes.get(parentId);
    if (!parent) return [];

    return parent.childIds
      .map((id) => this.nodes.get(id))
      .filter((n): n is MutableAgentNode => n !== undefined)
      .map(toReadonly);
  }

  /**
   * Get summary statistics for the hierarchy.
   */
  getSummary(): {
    readonly totalAgents: number;
    readonly activeAgents: number;
    readonly completedAgents: number;
    readonly failedAgents: number;
    readonly maxDepthReached: number;
    readonly maxDepthAllowed: number;
  } {
    let active = 0;
    let completed = 0;
    let failed = 0;
    let deepest = 0;

    for (const node of this.nodes.values()) {
      if (node.status === "pending" || node.status === "running") active++;
      if (node.status === "completed") completed++;
      if (node.status === "failed") failed++;
      if (node.depth > deepest) deepest = node.depth;
    }

    return {
      totalAgents: this.nodes.size,
      activeAgents: active,
      completedAgents: completed,
      failedAgents: failed,
      maxDepthReached: deepest,
      maxDepthAllowed: this.maxDepth,
    };
  }
}

// -- SocietyBackedHierarchy --------------------------------------------------

/**
 * SocietyBackedHierarchy — joins the depth-limiter gate with the
 * multi-agent-society/society.ts simulator and the
 * generative-agents-deep/observation-stream.ts memory-augmented feed.
 *
 * Use this when you want hierarchy-bounded spawning AND a deterministic
 * tick loop where every spawned agent observes a shared World and writes
 * observations into a per-instance memory pool (QB#7 — no module-level
 * state).
 *
 * Honest stub note (QB#6): observation-stream requires a caller-supplied
 * embedding vector. When the caller doesn't supply one, we use a
 * deterministic 8-d hash of the action text rather than a fake "default"
 * vector. This is documented at {@link defaultEmbedding}.
 */
export interface SocietyHierarchyConfig {
  /** Depth ceiling — forwarded to AgentHierarchyManager. */
  readonly maxDepth?: number;
  /** World/simulator seed; forwarded to Society. */
  readonly seed: number;
  /** Optional world description seen by all agents. */
  readonly worldDescription?: string;
  /** Decay rate per tick for memory retrieval (default 0.05). */
  readonly memoryDecayRate?: number;
  /** TopK memories returned per retrieve() (default 5). */
  readonly memoryTopK?: number;
  /**
   * Caller-provided embedder. If omitted, a deterministic 8-d hash is
   * used so retrieval still works for tests without burning model tokens.
   */
  readonly embedder?: (text: string) => readonly number[];
}

const DEFAULT_DECAY_RATE = 0.05;
const DEFAULT_TOPK = 5;

/**
 * Deterministic 8-d embedding hash. NOT a semantic embedder — it just
 * gives observation-stream a non-zero vector so cosine works. Identical
 * strings produce identical vectors, different strings differ.
 */
function defaultEmbedding(text: string): readonly number[] {
  const dims = 8;
  const out = new Array<number>(dims).fill(0);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const slot = i % dims;
    const prev = out[slot] ?? 0;
    out[slot] = prev + ((c * 2654435761) >>> 0) / 4_294_967_296;
  }
  return Object.freeze(out);
}

export class SocietyBackedHierarchy {
  private readonly hierarchy: AgentHierarchyManager;
  private readonly memories: MemoryRecord[] = [];
  private readonly embedder: (text: string) => readonly number[];
  private readonly decayRate: number;
  private readonly topK: number;
  private readonly seed: number;
  private readonly worldDescription: string | undefined;
  private _society: Society | null = null;

  constructor(config: SocietyHierarchyConfig) {
    this.hierarchy = new AgentHierarchyManager(config.maxDepth ?? 2);
    this.embedder = config.embedder ?? defaultEmbedding;
    this.decayRate = config.memoryDecayRate ?? DEFAULT_DECAY_RATE;
    this.topK = config.memoryTopK ?? DEFAULT_TOPK;
    this.seed = config.seed;
    this.worldDescription = config.worldDescription;
    // Honest stub (QB#6): no fake "default" Society. The first
    // spawnSocietyAgent call materializes it; tick() before any spawn
    // throws a clear error instead of pretending to run.
  }

  private buildSocietyConfig(roster: readonly SocietyAgent[]): SocietyConfig {
    return this.worldDescription !== undefined
      ? { seed: this.seed, worldDescription: this.worldDescription, agents: roster }
      : { seed: this.seed, agents: roster };
  }

  /**
   * Spawn a society agent under an optional parent. Enforces depth via
   * the hierarchy manager BEFORE constructing the SocietyAgent; if the
   * gate rejects, no society state is mutated.
   */
  spawnSocietyAgent(
    id: string,
    parentId: string | null,
    task: string,
    agentConfig: Omit<SocietyAgentConfig, "id">,
  ): AgentNode {
    // Gate first — throws if depth exceeded.
    const node = this.hierarchy.registerAgent(id, parentId, task);
    const sa = new SocietyAgent({ ...agentConfig, id });
    // Society's roster is immutable by design (QB#7), so we rebuild rather
    // than mutate. This is intentional — see society.ts header.
    const roster: readonly SocietyAgent[] =
      this._society === null ? [sa] : [...this._society.agents, sa];
    this._society = new Society(this.buildSocietyConfig(roster));
    return node;
  }

  /**
   * Advance the simulation one tick. Each agent's action is also ingested
   * as a memory record so future tick-driven planning can retrieve it.
   */
  async tick(): Promise<TickResult> {
    if (this._society === null) {
      throw new Error("SocietyBackedHierarchy.tick: no agents spawned yet");
    }
    const result = await this._society.tick();
    // Augment memory with observations of what each agent did this tick.
    for (const o of result.outputs) {
      const obs: Observation = {
        tick: result.tick,
        content: `${o.agentId}: ${o.action}`,
        embedding: this.embedder(o.action),
      };
      this.memories.push(ingest(obs));
    }
    return result;
  }

  /**
   * Retrieve memory-augmented observations by cosine + recency + importance.
   * Empty pool returns an empty array (QB#6 — no fake "default" memory).
   */
  recall(queryText: string, currentTick: number): readonly RetrievalResult[] {
    const query: RetrievalQuery = {
      embedding: this.embedder(queryText),
      currentTick,
      decayRate: this.decayRate,
      topK: this.topK,
    };
    return retrieve(this.memories, query);
  }

  /** Forward to hierarchy gate. */
  canSpawnChild(parentId: string): boolean {
    return this.hierarchy.canSpawnChild(parentId);
  }

  /** Forward to hierarchy gate. */
  updateStatus(id: string, status: AgentStatus): void {
    this.hierarchy.updateStatus(id, status);
  }

  /** Forward to hierarchy gate. */
  getAgent(id: string): AgentNode | null {
    return this.hierarchy.getAgent(id);
  }

  /** Forward to hierarchy gate. */
  getTree(): readonly AgentNode[] {
    return this.hierarchy.getTree();
  }

  /** Returns the underlying society for advanced read-only inspection. */
  get societyInstance(): Society {
    if (this._society === null) {
      throw new Error("SocietyBackedHierarchy.societyInstance: no agents spawned yet");
    }
    return this._society;
  }

  /** Number of memory records currently stored. */
  get memoryCount(): number {
    return this.memories.length;
  }
}

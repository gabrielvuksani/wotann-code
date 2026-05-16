/**
 * Squads — leader-led routing groups (port of multica's `@FrontendTeam` pattern).
 *
 * A Squad is a stable named group of agents with a designated leader.
 * The leader picks the right member for an incoming task.
 *
 * Why this exists: `team-templates.ts` ships templates (recipes for spawning
 * teams), and `agent-hierarchy.ts` enforces depth limits on a live hierarchy.
 * Neither answers the routing question: "I have a task — which member of
 * the @backend-team should pick it up?"
 *
 * Squad routing operates at the AgentId layer (provider-agnostic strings),
 * not at the provider-specific instance layer. The leader is a function that
 * given the task description and the candidate members returns the chosen
 * member. If no leader can be reached, fall back to deterministic
 * round-robin (state persisted next to the squads file).
 *
 * Persistence: `~/.wotann/squads.json`. Atomic writes via writeFileAtomic.
 *
 * Quality bars:
 *   - QB#7: per-instance state — RouterState lives on each Squad invocation,
 *     not as module-level globals.
 *   - QB#6: honest stubs — when no leader id is set OR the leader can't be
 *     reached, `routeToSquad` falls back to deterministic round-robin
 *     (inline at routeToSquad()), NOT a pretend "LLM picks the best
 *     member" facade. There is no separate `defaultLeader` symbol — the
 *     fallback is a property of routeToSquad, kept inline so callers can
 *     see the entire routing decision in one place.
 *   - Immutability: Squad is `Object.freeze`-d at construction; updates
 *     return new copies via update().
 */

import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeFileAtomic } from "../utils/atomic-io.js";
import { resolveWotannHome } from "../utils/wotann-home.js";

// ── Types ─────────────────────────────────────────────────

/**
 * Provider-agnostic agent identifier — e.g. "frontend-pro",
 * "claude-code-reviewer", "internal-planner". Matches WOTANN's
 * convention of treating agents as named instances regardless of which
 * provider/model executes them.
 */
export type AgentId = string;

export interface Squad {
  readonly id: string;
  readonly name: string;
  readonly leaderId: AgentId;
  readonly members: readonly AgentId[];
  readonly createdAt: string;
}

export interface SquadRoutingDecision {
  readonly squadId: string;
  readonly task: string;
  readonly chosenMember: AgentId;
  readonly reason: "leader-pick" | "round-robin-fallback";
  readonly decidedAt: string;
}

/**
 * Leader function: given a task and the members (NOT including the leader
 * itself), return the chosen member. Returning null/undefined or throwing
 * triggers the round-robin fallback. Must be deterministic for the same
 * (task, members) pair within a single process — callers may memoize.
 */
export type LeaderFn = (task: string, members: readonly AgentId[]) => AgentId | null | undefined;

/**
 * Per-squad round-robin state — index of the LAST member returned, so the
 * next call returns (lastIdx + 1) mod members.length.
 */
interface RouterState {
  readonly squadId: string;
  lastIdx: number;
}

// ── Errors ────────────────────────────────────────────────

export class SquadValidationError extends Error {
  override readonly name = "SquadValidationError" as const;
  constructor(message: string) {
    super(message);
  }
}

export class EmptySquadError extends Error {
  override readonly name = "EmptySquadError" as const;
  constructor(squadId: string) {
    super(`Squad "${squadId}" has no non-leader members to route to`);
  }
}

// ── Validation ────────────────────────────────────────────

function validateSquad(input: {
  readonly id: string;
  readonly name: string;
  readonly leaderId: AgentId;
  readonly members: readonly AgentId[];
}): void {
  if (input.id.trim().length === 0) {
    throw new SquadValidationError("Squad id must be a non-empty string");
  }
  if (input.name.trim().length === 0) {
    throw new SquadValidationError("Squad name must be a non-empty string");
  }
  if (input.leaderId.trim().length === 0) {
    throw new SquadValidationError("Squad leaderId must be a non-empty string");
  }
  const dedup = new Set(input.members.map((m) => m.trim()));
  if (dedup.size !== input.members.length) {
    throw new SquadValidationError(
      `Squad "${input.id}" has duplicate members: ${input.members.join(", ")}`,
    );
  }
}

// ── Constructors ──────────────────────────────────────────

export function createSquad(input: {
  readonly id: string;
  readonly name: string;
  readonly leaderId: AgentId;
  readonly members: readonly AgentId[];
  readonly createdAt?: string;
}): Squad {
  validateSquad(input);
  const squad: Squad = Object.freeze({
    id: input.id,
    name: input.name,
    leaderId: input.leaderId,
    members: Object.freeze([...input.members]),
    createdAt: input.createdAt ?? new Date().toISOString(),
  });
  return squad;
}

/**
 * Return a NEW Squad with the given fields replaced. Original is unchanged.
 */
export function updateSquad(
  squad: Squad,
  patch: Partial<Pick<Squad, "name" | "leaderId" | "members">>,
): Squad {
  return createSquad({
    id: squad.id,
    name: patch.name ?? squad.name,
    leaderId: patch.leaderId ?? squad.leaderId,
    members: patch.members ?? squad.members,
    createdAt: squad.createdAt,
  });
}

// ── Routing ───────────────────────────────────────────────

/**
 * Members eligible for routing — everyone except the leader. We exclude
 * the leader from candidate pool because routing to oneself is degenerate
 * (the leader is the router; if they are also the executor, the squad
 * collapses to a single agent).
 */
function routableMembers(squad: Squad): readonly AgentId[] {
  return squad.members.filter((m) => m !== squad.leaderId);
}

/**
 * Route a task to a squad member. The leader picks first; on failure we
 * fall back to deterministic round-robin using the provided state.
 *
 * The state is mutated in place (lastIdx increments) so callers that want
 * persistence must save state.lastIdx after every call. This matches
 * WOTANN's pattern of "small mutable state behind well-typed interfaces."
 */
export function routeToSquad(
  squad: Squad,
  task: string,
  options?: {
    readonly leader?: LeaderFn;
    readonly state?: RouterState;
  },
): SquadRoutingDecision {
  const members = routableMembers(squad);
  if (members.length === 0) {
    throw new EmptySquadError(squad.id);
  }

  const leader = options?.leader;
  if (leader) {
    try {
      const pick = leader(task, members);
      if (pick && members.includes(pick)) {
        return Object.freeze({
          squadId: squad.id,
          task,
          chosenMember: pick,
          reason: "leader-pick" as const,
          decidedAt: new Date().toISOString(),
        });
      }
    } catch {
      // Fall through to round-robin — never surface leader exceptions to
      // the caller; degradation is the whole point of the fallback.
    }
  }

  // Round-robin fallback.
  const state = options?.state ?? { squadId: squad.id, lastIdx: -1 };
  const next = (state.lastIdx + 1) % members.length;
  state.lastIdx = next;
  return Object.freeze({
    squadId: squad.id,
    task,
    chosenMember: members[next]!,
    reason: "round-robin-fallback" as const,
    decidedAt: new Date().toISOString(),
  });
}

// ── Persistence ───────────────────────────────────────────

const SQUADS_FILE = "squads.json";

interface SquadsFile {
  readonly version: 1;
  readonly squads: readonly Squad[];
  readonly routerState: readonly RouterState[];
}

export function defaultSquadsPath(): string {
  // Symmetric with sibling modules (creations.ts, etc.): join the
  // canonical home root with the file constant rather than abusing
  // `resolveWotannHomeSubdir(".")` which depends on `path.join`'s "."
  // collapse rule and reads as a typo at the call site.
  return join(resolveWotannHome(), SQUADS_FILE);
}

export class SquadStore {
  private readonly path: string;
  private squads: Map<string, Squad>;
  private states: Map<string, RouterState>;

  constructor(path?: string) {
    this.path = path ?? defaultSquadsPath();
    this.squads = new Map();
    this.states = new Map();
    this.load();
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const raw = readFileSync(this.path, "utf-8");
      const parsed = JSON.parse(raw) as Partial<SquadsFile>;
      if (parsed.version !== 1) return; // Future-proofing — silently skip
      for (const s of parsed.squads ?? []) {
        // Re-construct via createSquad so validation + freezing happens.
        this.squads.set(s.id, createSquad(s));
      }
      for (const st of parsed.routerState ?? []) {
        this.states.set(st.squadId, { squadId: st.squadId, lastIdx: st.lastIdx });
      }
    } catch {
      // Best-effort: corrupt files are treated as empty, not fatal.
    }
  }

  save(): void {
    const dir = dirname(this.path);
    mkdirSync(dir, { recursive: true });
    const data: SquadsFile = {
      version: 1,
      squads: [...this.squads.values()],
      routerState: [...this.states.values()],
    };
    writeFileAtomic(this.path, JSON.stringify(data, null, 2));
  }

  upsert(squad: Squad): void {
    this.squads.set(squad.id, squad);
  }

  remove(id: string): boolean {
    const deleted = this.squads.delete(id);
    this.states.delete(id);
    return deleted;
  }

  get(id: string): Squad | null {
    return this.squads.get(id) ?? null;
  }

  list(): readonly Squad[] {
    return [...this.squads.values()];
  }

  /**
   * Route via this store. Looks up the squad by id, looks up its router
   * state, runs the routing decision, and persists the updated state.
   */
  route(squadId: string, task: string, leader?: LeaderFn): SquadRoutingDecision {
    const squad = this.squads.get(squadId);
    if (!squad) {
      throw new SquadValidationError(`Squad "${squadId}" not found`);
    }
    let state = this.states.get(squadId);
    if (!state) {
      state = { squadId, lastIdx: -1 };
      this.states.set(squadId, state);
    }
    const opts: { leader?: LeaderFn; state: RouterState } = { state };
    if (leader) opts.leader = leader;
    const decision = routeToSquad(squad, task, opts);
    this.save();
    return decision;
  }

  /** The file path this store reads/writes. */
  get storagePath(): string {
    return this.path;
  }
}

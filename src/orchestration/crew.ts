/**
 * Crew — role-based multi-agent orchestration (crewAI + MetaGPT).
 *
 * crewAI (https://github.com/crewAIInc/crewAI) and MetaGPT
 * (https://github.com/FoundationAgents/MetaGPT) both ship "team of typed
 * roles" abstractions where a Crew (or Team) owns a roster of agents with
 * distinct system prompts and tool affinities, and `execute(task)` dispatches
 * the task through the role chain.
 *
 * This module provides a typed, immutable Role registry and a Crew assembly
 * helper. It is provider-agnostic — the caller injects an `executor` that
 * actually calls an LLM for one role; the Crew chains the executor outputs.
 *
 * Quality bars:
 *   - QB #6  honest stubs: missing executor → deterministic fixture that
 *     returns role.systemPromptTemplate prefix + task.
 *   - QB #7  per-call state: every Crew has its own roles+executor; no
 *     module globals.
 *   - QB #13 env guard: no env reads.
 *   - QB #14 verification: tests cover Crew.assemble, Crew.execute,
 *     unknown-role rejection, fixture-fallback path.
 */

// ── Role registry ───────────────────────────────────────────

export type RoleId = "Researcher" | "Engineer" | "Reviewer" | "PM";

export interface Role {
  readonly id: RoleId;
  readonly title: string;
  readonly systemPromptTemplate: string;
  readonly toolAffinity: readonly string[];
}

const RESEARCHER: Role = Object.freeze({
  id: "Researcher",
  title: "Researcher",
  systemPromptTemplate:
    "You are a thorough Researcher. Find prior art, citations, and gaps. " +
    "Output: JSON {findings:[{claim, source, confidence}], gaps:[]}.",
  toolAffinity: Object.freeze(["WebFetch", "WebSearch", "context7", "github-search"]),
});

const ENGINEER: Role = Object.freeze({
  id: "Engineer",
  title: "Engineer",
  systemPromptTemplate:
    "You are a strict Engineer. Implement minimal code that satisfies the task. " +
    "Hard rules: no scope creep, immutable patterns, TS strict, comprehensive errors.",
  toolAffinity: Object.freeze(["Edit", "Write", "Bash", "Read"]),
});

const REVIEWER: Role = Object.freeze({
  id: "Reviewer",
  title: "Reviewer",
  systemPromptTemplate:
    "You are a Reviewer. Apply OWASP + correctness + style review to the diff. " +
    "Output: JSON {findings:[{severity, file, line, why}]}.",
  toolAffinity: Object.freeze(["Read", "Bash", "Grep"]),
});

const PM: Role = Object.freeze({
  id: "PM",
  title: "Project Manager",
  systemPromptTemplate:
    "You are the PM. Sequence subtasks, assign roles, and gate phase " +
    "transitions on entry/exit criteria. Output: JSON {phases:[{role, task, gate}]}.",
  toolAffinity: Object.freeze(["TaskCreate"]),
});

const REGISTRY: Readonly<Record<RoleId, Role>> = Object.freeze({
  Researcher: RESEARCHER,
  Engineer: ENGINEER,
  Reviewer: REVIEWER,
  PM: PM,
});

/** Look up a role by id. Returns null when unknown. Pure. */
export function getRole(id: RoleId): Role | null {
  return REGISTRY[id] ?? null;
}

/** Snapshot of the registry — immutable, callers cannot mutate. */
export function listRoles(): readonly Role[] {
  return Object.freeze([RESEARCHER, ENGINEER, REVIEWER, PM]);
}

// ── Crew ────────────────────────────────────────────────────

export type CrewExecutor = (input: CrewExecInput) => Promise<CrewExecOutput>;

export interface CrewExecInput {
  readonly role: Role;
  readonly task: string;
  readonly priorOutputs: readonly CrewStepOutput[];
}

export interface CrewExecOutput {
  readonly ok: boolean;
  readonly output: string;
  readonly error?: string;
}

export interface CrewStepOutput {
  readonly roleId: RoleId;
  readonly output: string;
  readonly ok: boolean;
  readonly error?: string;
}

export interface CrewResult {
  readonly task: string;
  readonly steps: readonly CrewStepOutput[];
  readonly ok: boolean;
}

export interface CrewAssembleOptions {
  readonly executor?: CrewExecutor;
}

export interface Crew {
  readonly roles: readonly Role[];
  execute(task: string): Promise<CrewResult>;
}

/**
 * Assemble a Crew from a list of role IDs (in execution order).
 * Throws on unknown role IDs (programmer error — fail fast).
 */
export function assembleCrew(roleIds: readonly RoleId[], options: CrewAssembleOptions = {}): Crew {
  if (!Array.isArray(roleIds) || roleIds.length === 0) {
    throw new Error("crew: at least one role is required");
  }
  const roles: Role[] = [];
  for (const id of roleIds) {
    const r = getRole(id);
    if (!r) {
      throw new Error(`crew: unknown role "${id}"`);
    }
    roles.push(r);
  }
  const executor: CrewExecutor = options.executor ?? deterministicFixtureExecutor;
  const frozenRoles = Object.freeze(roles);
  return {
    roles: frozenRoles,
    async execute(task: string): Promise<CrewResult> {
      if (typeof task !== "string" || task.length === 0) {
        throw new Error("crew: task must be a non-empty string");
      }
      const steps: CrewStepOutput[] = [];
      for (const role of frozenRoles) {
        const exec = await safeExec(executor, {
          role,
          task,
          priorOutputs: steps.map((s) => ({ ...s })),
        });
        steps.push({
          roleId: role.id,
          ok: exec.ok,
          output: exec.output,
          ...(exec.error !== undefined ? { error: exec.error } : {}),
        });
        if (!exec.ok) {
          return { task, steps, ok: false };
        }
      }
      return { task, steps, ok: true };
    },
  };
}

async function safeExec(fn: CrewExecutor, input: CrewExecInput): Promise<CrewExecOutput> {
  try {
    return await fn(input);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, output: "", error: reason };
  }
}

// ── Honest test fixture ─────────────────────────────────────

async function deterministicFixtureExecutor(input: CrewExecInput): Promise<CrewExecOutput> {
  const tag = `[fixture/${input.role.id}]`;
  const prior =
    input.priorOutputs.length > 0
      ? ` priorRoles=${input.priorOutputs.map((p) => p.roleId).join(",")}`
      : "";
  return {
    ok: true,
    output: `${tag} ${input.role.systemPromptTemplate.slice(0, 64)}… task=${input.task}${prior}`,
  };
}

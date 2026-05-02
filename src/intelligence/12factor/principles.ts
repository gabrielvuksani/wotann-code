/**
 * 12-Factor Agents principles catalog — port of
 * https://github.com/humanlayer/12-factor-agents.
 *
 * WHAT
 *   A typed catalog of the 12 design principles for production-grade
 *   agents (own your prompts, own your context window, control your
 *   control flow, etc.). Each principle has an id, a short slug, a
 *   one-line summary, and a typed `check` that takes an `AgentSpec` and
 *   returns whether the principle is honored.
 *
 * WHY
 *   The 12-factor doc is prose. WOTANN needs the rules MECHANICALLY
 *   enforceable so a developer can run `validate(spec)` and get
 *   `{passed: 9, violations: [...]}` instead of re-reading the README.
 *
 * QUALITY BARS
 *   QB #6  honest stubs — checks that can't be statically determined
 *          return `unknown`, not a fake `passed`.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Agent spec the checks evaluate ────────────────────────

/**
 * The structural shape an agent surface MUST report so checks can
 * evaluate it. Every field is optional because not every agent will
 * declare every dimension; missing fields yield `unknown` results.
 */
export interface AgentSpec {
  /** Are prompts owned in source (not mutated by tooling)? */
  readonly ownsPrompts?: boolean;
  /** Are tools defined as structured outputs (not opaque text)? */
  readonly toolsAreStructured?: boolean;
  /** Does the caller manage the context window explicitly? */
  readonly ownsContext?: boolean;
  /** Does the agent unify execution + memory + state? */
  readonly unifiedState?: boolean;
  /** Can an agent be paused and resumed? */
  readonly pauseable?: boolean;
  /** Are control flow + tools owned by the caller? */
  readonly ownsControlFlow?: boolean;
  /** Are errors compacted into the context (not silently dropped)? */
  readonly compactsErrors?: boolean;
  /** Are agents small/focused (single concern)? */
  readonly small?: boolean;
  /** Are agents triggerable from anywhere (CLI, API, UI)? */
  readonly triggerable?: boolean;
  /** Does the agent use human-as-tool when needed? */
  readonly hasHumanTool?: boolean;
  /** Are launches stateless? */
  readonly statelessLaunch?: boolean;
  /** Does the spec own ALL prompts (no library defaults)? */
  readonly ownsAllPrompts?: boolean;
}

// ── Principle catalog ─────────────────────────────────────

export interface Principle {
  readonly id: number;
  readonly slug: string;
  readonly title: string;
  readonly check: (spec: AgentSpec) => "passed" | "violated" | "unknown";
}

/** Build a check that reads a single boolean field. */
function boolCheck(field: keyof AgentSpec): Principle["check"] {
  return (spec: AgentSpec) => {
    const v = spec[field];
    if (v === true) return "passed";
    if (v === false) return "violated";
    return "unknown";
  };
}

export const PRINCIPLES: readonly Principle[] = Object.freeze([
  Object.freeze({
    id: 1,
    slug: "natural-language-to-tools",
    title: "Natural language is the primary interface; tools are structured outputs.",
    check: boolCheck("toolsAreStructured"),
  }),
  Object.freeze({
    id: 2,
    slug: "own-your-prompts",
    title: "Own your prompts (do not let frameworks mutate them).",
    check: boolCheck("ownsPrompts"),
  }),
  Object.freeze({
    id: 3,
    slug: "own-your-context-window",
    title: "Own your context window (token budget is yours to manage).",
    check: boolCheck("ownsContext"),
  }),
  Object.freeze({
    id: 4,
    slug: "tools-are-structured-outputs",
    title: "Tools are structured outputs (not strings, not opaque blobs).",
    check: boolCheck("toolsAreStructured"),
  }),
  Object.freeze({
    id: 5,
    slug: "unify-state",
    title: "Unify execution state + memory + business state.",
    check: boolCheck("unifiedState"),
  }),
  Object.freeze({
    id: 6,
    slug: "launch-pause-resume",
    title: "Launch, pause, and resume agents with the same primitive.",
    check: boolCheck("pauseable"),
  }),
  Object.freeze({
    id: 7,
    slug: "human-as-tool",
    title: "Treat humans as a tool the agent can call.",
    check: boolCheck("hasHumanTool"),
  }),
  Object.freeze({
    id: 8,
    slug: "own-control-flow",
    title: "Own your control flow (don't outsource to agentic frameworks).",
    check: boolCheck("ownsControlFlow"),
  }),
  Object.freeze({
    id: 9,
    slug: "compact-errors",
    title: "Compact errors into the context window (so the model can react).",
    check: boolCheck("compactsErrors"),
  }),
  Object.freeze({
    id: 10,
    slug: "small-focused-agents",
    title: "Agents should be small and focused.",
    check: boolCheck("small"),
  }),
  Object.freeze({
    id: 11,
    slug: "trigger-from-anywhere",
    title: "Trigger agents from anywhere (CLI, webhook, queue, UI).",
    check: boolCheck("triggerable"),
  }),
  Object.freeze({
    id: 12,
    slug: "stateless-reducer",
    title: "Make your agent a stateless reducer (pure on inputs).",
    check: boolCheck("statelessLaunch"),
  }),
]);

/** Get a principle by id. Returns undefined for unknown ids. */
export function getPrinciple(id: number): Principle | undefined {
  return PRINCIPLES.find((p) => p.id === id);
}

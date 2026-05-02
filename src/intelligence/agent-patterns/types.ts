/**
 * Type definitions for the agent-pattern catalog.
 *
 * Split from `catalog.ts` so the data file (`patterns.ts`) and the
 * helper file (`catalog.ts`) can both import the types without each
 * exceeding the 250-LOC ceiling.
 */

/**
 * Coarse classification of *what kind of work* a pattern is for.
 *
 * - `single-shot`   — produces a single answer (Plan-and-Execute, ReAct)
 * - `iterative`     — refines through multiple turns (Reflexion, Critic-Refine)
 * - `branching`     — explores multiple paths (Tree-of-Thought, Graph-of-Thought)
 * - `ensemble`      — aggregates multiple independent attempts (Self-Consistency, Multi-Agent-Debate)
 * - `verification`  — confirms or repairs an answer (Chain-of-Verification)
 */
export type AgentPatternKind =
  | "single-shot"
  | "iterative"
  | "branching"
  | "ensemble"
  | "verification";

export interface AgentPatternRef {
  readonly title: string;
  readonly url: string;
}

/**
 * One agent design pattern. `when` is a list of free-text task signals
 * that suggest the pattern fits — it is what the pattern-mapper scores
 * against. `structure` is a one-paragraph description of the loop / DAG.
 */
export interface AgentPattern {
  readonly name: string;
  readonly kind: AgentPatternKind;
  readonly description: string;
  readonly when: readonly string[];
  readonly structure: string;
  readonly references: readonly AgentPatternRef[];
}

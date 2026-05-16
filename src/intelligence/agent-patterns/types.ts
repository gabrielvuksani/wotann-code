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
 * Documented impact of running a pattern at a given model-size tier.
 * Reflexion-style intrinsic self-correction has been shown to REGRESS
 * sub-13B models in CRITIC / GLoRe / Huang et al. ablations — without
 * execution feedback the model just convinces itself of a worse
 * answer (arXiv:2310.01798, arXiv:2305.11738).
 *
 *   - `boosts`     — pattern reliably improves outcomes at this tier
 *   - `neutral`    — no measurable delta in published evals
 *   - `regresses`  — pattern documented to DEGRADE outcomes at this
 *                    tier; pattern-mapper should gate it out unless
 *                    the caller opts in explicitly.
 */
export type PatternImpact = "boosts" | "neutral" | "regresses";

export interface ModelSizeApplicability {
  readonly tiny: PatternImpact;
  readonly small: PatternImpact;
  readonly medium: PatternImpact;
  readonly large: PatternImpact;
}

/**
 * One agent design pattern. `when` is a list of free-text task signals
 * that suggest the pattern fits — it is what the pattern-mapper scores
 * against. `structure` is a one-paragraph description of the loop / DAG.
 *
 * `applicability` (optional) — per-tier impact bands. When present,
 * the pattern-mapper can gate the pattern out for tiers marked
 * `regresses` unless the caller explicitly opts in. Omit on patterns
 * we don't yet have evidence for; the mapper treats them as neutral
 * across tiers.
 */
export interface AgentPattern {
  readonly name: string;
  readonly kind: AgentPatternKind;
  readonly description: string;
  readonly when: readonly string[];
  readonly structure: string;
  readonly references: readonly AgentPatternRef[];
  readonly applicability?: ModelSizeApplicability;
}

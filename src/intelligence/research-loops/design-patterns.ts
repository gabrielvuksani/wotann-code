/**
 * Agent Design Patterns Library — GenAI_Agents catalog.
 *
 * Inspired by https://github.com/NirDiamant/GenAI_Agents. Names + describes
 * common agent loop patterns and provides a typed selection heuristic that
 * picks a pattern from a free-text task description.
 *
 * The selection heuristic is keyword-based and deterministic. Callers that
 * want LLM-grade selection can pass an optional tiebreaker — same shape as
 * domain-router.ts — but the default path stays pure.
 *
 * Quality bars:
 *   QB #6  honest stubs — when nothing matches, returns the "ReAct" default
 *          with confidence=0 and reason="default", never invents a score.
 *   QB #7  per-call state — every selectPattern() takes input, returns new.
 *   QB #14 verification — covered in design-patterns.test.ts.
 */

// ── Pattern Registry ───────────────────────────────────

export type PatternId =
  | "ReAct"
  | "Plan-and-Execute"
  | "Critic-Refine"
  | "Self-Consistency"
  | "Tree-of-Thought";

export interface PatternSpec {
  readonly id: PatternId;
  readonly title: string;
  readonly description: string;
  readonly bestFor: readonly string[];
  readonly tradeoffs: string;
  /** Lowercase task-description triggers that hint at this pattern. */
  readonly triggers: readonly string[];
  /** Token-budget multiplier vs a single direct call (rough). */
  readonly costMultiplier: number;
}

const REACT: PatternSpec = Object.freeze({
  id: "ReAct" as const,
  title: "ReAct",
  description:
    "Interleaves reasoning (thought) and tool use (action) in a single loop. " +
    "Each step: think, act, observe, repeat. The default for tool-using agents.",
  bestFor: Object.freeze(["interactive", "tool-use", "exploration", "general"]),
  tradeoffs: "Cheap, simple, well-studied; can drift on long horizons without checkpoint.",
  triggers: Object.freeze(["search", "fetch", "lookup", "tool", "interactive", "explore"]),
  costMultiplier: 1.5,
});

const PLAN_EXECUTE: PatternSpec = Object.freeze({
  id: "Plan-and-Execute" as const,
  title: "Plan-and-Execute",
  description:
    "Decompose into an ordered plan up-front, then execute each step with a " +
    "smaller agent. Good for long-horizon tasks where the steps are knowable.",
  bestFor: Object.freeze(["multi-step", "long-horizon", "predictable"]),
  tradeoffs: "Plans go stale on unexpected obstacles; needs replanning hooks.",
  triggers: Object.freeze(["plan", "phases", "steps", "milestones", "roadmap", "long"]),
  costMultiplier: 1.8,
});

const CRITIC_REFINE: PatternSpec = Object.freeze({
  id: "Critic-Refine" as const,
  title: "Critic-Refine",
  description:
    "Generate a candidate, critique it, then refine. The critic can be a " +
    "different prompt or model. Good when correctness > speed.",
  bestFor: Object.freeze(["code-review", "writing", "fact-check", "correctness"]),
  tradeoffs: "Doubles token cost; critic can rubber-stamp without grounded checks.",
  triggers: Object.freeze(["review", "critique", "refine", "improve", "verify", "audit"]),
  costMultiplier: 2.2,
});

const SELF_CONSISTENCY: PatternSpec = Object.freeze({
  id: "Self-Consistency" as const,
  title: "Self-Consistency",
  description:
    "Sample N independent reasoning paths, then majority-vote the final " +
    "answer. Best for tasks with a verifiable single answer (math, mcq).",
  bestFor: Object.freeze(["math", "multiple-choice", "verifiable"]),
  tradeoffs: "N× cost; degrades on tasks with no single correct answer.",
  triggers: Object.freeze(["math", "calculate", "compute", "answer", "solve", "vote"]),
  costMultiplier: 5,
});

const TREE_OF_THOUGHT: PatternSpec = Object.freeze({
  id: "Tree-of-Thought" as const,
  title: "Tree-of-Thought",
  description:
    "Maintain a tree of partial reasoning states, score and prune at each " +
    "expansion. Good for combinatorial / search-heavy problems.",
  bestFor: Object.freeze(["puzzle", "search", "combinatorial", "planning"]),
  tradeoffs: "Costly; needs a good heuristic scorer to beat ReAct.",
  triggers: Object.freeze(["puzzle", "tree", "search", "branch", "explore", "alternatives"]),
  costMultiplier: 6,
});

const REGISTRY: Readonly<Record<PatternId, PatternSpec>> = Object.freeze({
  ReAct: REACT,
  "Plan-and-Execute": PLAN_EXECUTE,
  "Critic-Refine": CRITIC_REFINE,
  "Self-Consistency": SELF_CONSISTENCY,
  "Tree-of-Thought": TREE_OF_THOUGHT,
});

export function listPatterns(): readonly PatternSpec[] {
  return Object.freeze([REACT, PLAN_EXECUTE, CRITIC_REFINE, SELF_CONSISTENCY, TREE_OF_THOUGHT]);
}

export function getPattern(id: PatternId): PatternSpec {
  return REGISTRY[id];
}

// ── Selector ───────────────────────────────────────────

export interface PatternSelection {
  readonly pattern: PatternSpec;
  readonly confidence: number;
  readonly reason: "trigger-match" | "default";
  readonly hits: readonly string[];
}

/**
 * Pick a pattern by scanning a free-text task for trigger words. Empty
 * input → ReAct default with confidence 0 and reason "default". Pure.
 */
export function selectPattern(task: string): PatternSelection {
  if (typeof task !== "string") {
    throw new Error("design-patterns: task must be string");
  }
  const trimmed = task.trim().toLowerCase();
  if (trimmed.length === 0) {
    return Object.freeze({
      pattern: REACT,
      confidence: 0,
      reason: "default",
      hits: [],
    });
  }

  const counts = new Map<PatternId, string[]>();
  for (const pat of listPatterns()) {
    const hits: string[] = [];
    for (const trig of pat.triggers) {
      if (trimmed.includes(trig)) hits.push(trig);
    }
    if (hits.length > 0) counts.set(pat.id, hits);
  }

  if (counts.size === 0) {
    return Object.freeze({
      pattern: REACT,
      confidence: 0,
      reason: "default",
      hits: [],
    });
  }

  const ranked = [...counts.entries()].sort((a, b) => b[1].length - a[1].length);
  const top = ranked[0];
  if (!top) {
    return Object.freeze({
      pattern: REACT,
      confidence: 0,
      reason: "default",
      hits: [],
    });
  }
  const [id, hits] = top;
  return Object.freeze({
    pattern: getPattern(id),
    confidence: Math.min(1, hits.length / 3),
    reason: "trigger-match",
    hits,
  });
}

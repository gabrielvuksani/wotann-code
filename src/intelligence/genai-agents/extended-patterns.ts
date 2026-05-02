/**
 * Extended GenAI agent patterns —
 * inspired by https://github.com/NirDiamant/GenAI_Agents and recent papers.
 *
 * WHAT
 *   Catalog of 6 advanced reasoning/generation patterns that complement
 *   the existing src/intelligence/agent-patterns catalog. Includes a
 *   selection heuristic that scores patterns against task signals.
 *
 * WHY
 *   The existing catalog covers classical loops (Plan-and-Execute,
 *   ReAct, Reflexion, etc.). This module adds NEWER/SPECIALIZED
 *   patterns that don't fit those families: Skeleton-of-Thought,
 *   Constitutional AI, RAFT, Self-Refine, Chain-of-Density, GraphRAG.
 *
 * QUALITY BARS
 *   QB #6  honest selection — when no pattern scores positively, the
 *          selector returns `null`, never a fake "best guess".
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export type ExtendedPatternKind =
  | "skeleton-decompose"
  | "constitution-revise"
  | "tuning-strategy"
  | "self-refine"
  | "compression-rewrite"
  | "graph-augmented";

export interface PatternRef {
  readonly title: string;
  readonly url: string;
}

export interface ExtendedPattern {
  readonly name: string;
  readonly kind: ExtendedPatternKind;
  readonly description: string;
  /** Free-text task signals scored by {@link selectPattern}. */
  readonly when: readonly string[];
  readonly structure: string;
  readonly references: readonly PatternRef[];
}

// ── Catalog ───────────────────────────────────────────────

export const EXTENDED_PATTERNS: readonly ExtendedPattern[] = [
  {
    name: "Skeleton-of-Thought",
    kind: "skeleton-decompose",
    description:
      "Generate a skeleton outline first, then expand each point in parallel. Faster, more structured.",
    when: ["long answer", "structured response", "outline first", "parallel expansion", "essay"],
    structure:
      "Stage 1: emit a numbered skeleton of N points. Stage 2: expand each point independently and concatenate.",
    references: [
      {
        title: "Skeleton-of-Thought: Large Language Models Can Do Parallel Decoding",
        url: "https://arxiv.org/abs/2307.15337",
      },
    ],
  },
  {
    name: "Constitutional AI",
    kind: "constitution-revise",
    description:
      "After drafting, the agent self-critiques against a list of principles and revises until violations are resolved.",
    when: ["safety review", "alignment", "principle compliance", "policy check", "self critique"],
    structure:
      "Draft -> critique against constitution rules -> revise -> repeat until no violations remain or max iterations.",
    references: [
      {
        title: "Constitutional AI: Harmlessness from AI Feedback",
        url: "https://arxiv.org/abs/2212.08073",
      },
    ],
  },
  {
    name: "RAFT",
    kind: "tuning-strategy",
    description:
      "Retrieval-Augmented Fine-Tuning — train the model to cite supporting documents and ignore distractors during RAG.",
    when: [
      "RAG accuracy",
      "citation quality",
      "ignore distractor",
      "fine tuning",
      "domain specific",
    ],
    structure:
      "Construct training set with golden + distractor docs; train model to answer only from golden, citing chunk ids.",
    references: [
      {
        title: "RAFT: Adapting Language Model to Domain Specific RAG",
        url: "https://arxiv.org/abs/2403.10131",
      },
    ],
  },
  {
    name: "Self-Refine",
    kind: "self-refine",
    description:
      "Iterative self-feedback loop: same model generates feedback on its own output and refines until quality plateaus.",
    when: ["draft revise", "polish output", "no external critic", "iterative", "writing"],
    structure:
      "Generate -> self-feedback (same model, different prompt) -> refine. Stop when feedback is null or budget exhausted.",
    references: [
      {
        title: "Self-Refine: Iterative Refinement with Self-Feedback",
        url: "https://arxiv.org/abs/2303.17651",
      },
    ],
  },
  {
    name: "Chain-of-Density",
    kind: "compression-rewrite",
    description:
      "Iteratively rewrite a summary, increasing entity density without growing length. Yields denser, more informative summaries.",
    when: ["summarization", "compression", "dense summary", "entity rich", "rewrite shorter"],
    structure:
      "Initial summary -> add entities while preserving length -> repeat N times -> output last revision.",
    references: [
      {
        title: "From Sparse to Dense: GPT-4 Summarization with Chain of Density Prompting",
        url: "https://arxiv.org/abs/2309.04269",
      },
    ],
  },
  {
    name: "GraphRAG",
    kind: "graph-augmented",
    description:
      "Build a knowledge graph from the corpus; query the graph for community summaries before retrieving leaf chunks.",
    when: ["multi hop reasoning", "knowledge graph", "global context", "community summary", "RAG"],
    structure:
      "Index: extract entities + relations -> cluster -> summarize communities. Query: pick communities -> retrieve chunks -> answer.",
    references: [
      {
        title: "From Local to Global: A Graph RAG Approach to Query-Focused Summarization",
        url: "https://arxiv.org/abs/2404.16130",
      },
    ],
  },
];

// ── Selection ─────────────────────────────────────────────

export interface PatternMatch {
  readonly pattern: ExtendedPattern;
  readonly score: number;
}

/**
 * Score patterns against the user's free-text task description by
 * counting case-insensitive `when`-tag substring hits. Returns
 * matches sorted by score descending; empty array when no signal hits.
 */
export function scorePatterns(taskDescription: string): readonly PatternMatch[] {
  if (typeof taskDescription !== "string" || taskDescription.length === 0) return [];
  const haystack = taskDescription.toLowerCase();
  const out: PatternMatch[] = [];
  for (const p of EXTENDED_PATTERNS) {
    let s = 0;
    for (const tag of p.when) {
      if (haystack.includes(tag.toLowerCase())) s += 1;
    }
    if (s > 0) out.push({ pattern: p, score: s });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Pick the single best pattern, or `null` when nothing scored — never
 * a fake first-entry default (QB #6 honest stub).
 */
export function selectPattern(taskDescription: string): ExtendedPattern | null {
  const scored = scorePatterns(taskDescription);
  return scored.length > 0 && scored[0] !== undefined ? scored[0].pattern : null;
}

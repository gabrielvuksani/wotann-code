/**
 * Extended agent patterns — ensemble, verification, and replanning.
 * Pure data; no side effects.
 *
 * Imported by `patterns.ts` which concatenates with `patterns-core.ts`
 * to form the full catalog. Split exists to keep each file under the
 * 250-LOC ceiling.
 */

import type { AgentPattern } from "./types.js";

export const PATTERNS_EXTENDED: readonly AgentPattern[] = [
  {
    name: "Self-Consistency",
    kind: "ensemble",
    description:
      "Sample N independent reasoning paths and take the majority answer. Robust to single-trace mistakes.",
    when: [
      "high stakes answer",
      "majority vote",
      "reduce variance",
      "math problem",
      "ambiguous prompt",
    ],
    structure:
      "Sample N traces with non-zero temperature. Vote on the final answer. Tie-break by trace likelihood.",
    references: [
      {
        title: "Self-Consistency Improves Chain of Thought",
        url: "https://arxiv.org/abs/2203.11171",
      },
    ],
  },
  {
    name: "Chain-of-Verification",
    kind: "verification",
    description:
      "After generating an answer, the agent generates verification questions, answers them independently, and revises.",
    when: [
      "fact check",
      "verify before answering",
      "reduce hallucination",
      "high-stakes claim",
      "grounded answer",
    ],
    structure:
      "Draft -> generate verification questions -> answer questions independently -> reconcile and emit final.",
    references: [
      {
        title: "Chain-of-Verification Reduces Hallucinations in LLMs",
        url: "https://arxiv.org/abs/2309.11495",
      },
    ],
  },
  {
    name: "Multi-Agent-Debate",
    kind: "ensemble",
    description:
      "Multiple agents argue different positions; consensus emerges through structured turn-taking.",
    when: [
      "controversial decision",
      "multiple viewpoints",
      "tradeoff analysis",
      "argue both sides",
      "structured debate",
    ],
    structure:
      "Spawn N agents with assigned positions. Round-robin: each rebuts. After K rounds, judge synthesizes.",
    references: [
      {
        title: "Improving Factuality and Reasoning via Multi-Agent Debate",
        url: "https://arxiv.org/abs/2305.14325",
      },
    ],
  },
  {
    name: "Generator-Critic",
    kind: "iterative",
    description:
      "Two specialized roles: a generator writes; a critic scores against a rubric. Used as a regression-safe optimization loop.",
    when: [
      "rubric scoring",
      "optimize against criteria",
      "scored output",
      "best of n with judge",
      "generator critic loop",
    ],
    structure:
      "Generator -> critic (returns score + feedback) -> generator (revises). Stop when score >= threshold or budget exhausted.",
    references: [
      {
        title: "Constitutional AI: Harmlessness from AI Feedback",
        url: "https://arxiv.org/abs/2212.08073",
      },
    ],
  },
  {
    name: "Plan-and-Execute-with-Replanning",
    kind: "iterative",
    description:
      "Plan-and-Execute extended with mid-flight replanning when an executed step fails or returns surprising data.",
    when: [
      "long task with unknowns",
      "reactive replan",
      "failure tolerant",
      "dynamic environment",
      "exploratory task",
    ],
    structure:
      "Plan -> execute step -> if step diverges from expected outcome, return to planner with new context. Otherwise continue.",
    references: [
      {
        title: "ReWOO: Decoupling Reasoning from Observations",
        url: "https://arxiv.org/abs/2305.18323",
      },
    ],
  },
  {
    name: "Agentic-Best-First-Tree-Search",
    kind: "branching",
    description:
      "Specialised Tree-of-Thought variant for debugging: each node is a hypothesis; expansion is investigation; scoring is evidence-based.",
    when: [
      "complex bug",
      "many possible causes",
      "hypothesis search",
      "evidence-driven debug",
      "best-first investigation",
    ],
    structure:
      "Frontier of hypotheses ranked by prior * fit. Pop highest, gather evidence, expand into refined hypotheses. Stop when one hypothesis is confirmed.",
    references: [
      {
        title: "Tree of Thoughts (debugging adaptation in WOTANN /tree-search)",
        url: "https://arxiv.org/abs/2305.10601",
      },
    ],
  },
];

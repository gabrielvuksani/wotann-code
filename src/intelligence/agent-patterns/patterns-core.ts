/**
 * Core agent patterns — the canonical six. Pure data; no side effects.
 *
 * Imported by `patterns.ts` which concatenates with `patterns-extended.ts`
 * to form the full catalog. Split exists to keep each file under the
 * 250-LOC ceiling.
 */

import type { AgentPattern } from "./types.js";

export const PATTERNS_CORE: readonly AgentPattern[] = [
  {
    name: "ReAct",
    kind: "single-shot",
    description:
      "Interleaved Reasoning + Acting. The model emits a thought, calls a tool, observes the result, and repeats until done.",
    when: [
      "tool use",
      "external lookup",
      "search the web",
      "read a file",
      "shell command",
      "api call",
    ],
    structure:
      "Loop: thought -> action -> observation -> thought ... until terminal answer or max steps.",
    references: [
      {
        title: "ReAct: Synergizing Reasoning and Acting in Language Models",
        url: "https://arxiv.org/abs/2210.03629",
      },
    ],
  },
  {
    name: "Plan-and-Execute",
    kind: "single-shot",
    description:
      "Two-stage: a planner LLM produces an ordered plan, an executor LLM (or tool harness) carries each step out.",
    when: [
      "multi-step task",
      "long horizon",
      "decompose this",
      "ordered subtasks",
      "before coding",
    ],
    structure:
      "Stage 1: planner emits ordered subtasks. Stage 2: executor handles each in turn, optionally re-planning on failure.",
    references: [
      {
        title: "Plan-and-Solve Prompting",
        url: "https://arxiv.org/abs/2305.04091",
      },
    ],
  },
  {
    name: "Reflexion",
    kind: "iterative",
    description:
      "Agent attempts a task, evaluates its own output, writes a textual self-reflection, and retries with the reflection in context.",
    when: [
      "previous attempt failed",
      "retry with lessons",
      "learn from mistake",
      "self-improve",
      "second attempt",
    ],
    structure:
      "Attempt -> evaluate -> store reflection in episodic memory -> retry with reflection prepended.",
    references: [
      {
        title: "Reflexion: Language Agents with Verbal Reinforcement Learning",
        url: "https://arxiv.org/abs/2303.11366",
      },
      // Counter-evidence: intrinsic self-reflection (no execution
      // feedback) regresses small models. Documented in:
      {
        title: "Large Language Models Cannot Self-Correct Reasoning Yet (Huang et al.)",
        url: "https://arxiv.org/abs/2310.01798",
      },
      {
        title: "CRITIC: LLMs Can Self-Correct with Tool-Interactive Critiquing",
        url: "https://arxiv.org/abs/2305.11738",
      },
    ],
    // Reflexion REGRESSES sub-13B models when used in its intrinsic
    // (no external feedback) form. The pattern-mapper should prefer
    // CRITIC-style external-feedback loops for tiny/small models.
    applicability: {
      tiny: "regresses",
      small: "regresses",
      medium: "neutral",
      large: "boosts",
    },
  },
  {
    name: "Tree-of-Thought",
    kind: "branching",
    description:
      "Search a tree of partial reasoning paths, expanding promising nodes and pruning dead ends.",
    when: [
      "complex puzzle",
      "search the space",
      "many possible paths",
      "best-first",
      "branching reasoning",
    ],
    structure:
      "Build a tree where each node is a partial thought. Expand top-K children per node. Prune by self-evaluation or external scorer.",
    references: [
      {
        title: "Tree of Thoughts: Deliberate Problem Solving with LLMs",
        url: "https://arxiv.org/abs/2305.10601",
      },
    ],
  },
  {
    name: "Graph-of-Thought",
    kind: "branching",
    description:
      "Generalises Tree-of-Thought to a DAG so partial results can be merged across branches.",
    when: [
      "merge partial answers",
      "diamond reasoning",
      "shared subproblem",
      "non-tree dependency",
      "complex synthesis",
    ],
    structure:
      "Each thought is a graph node. Edges encode 'used as input to'. Synthesis nodes combine multiple branches before final answer.",
    references: [
      {
        title: "Graph of Thoughts",
        url: "https://arxiv.org/abs/2308.09687",
      },
    ],
  },
  {
    name: "Critic-Refine",
    kind: "iterative",
    description:
      "Generator produces a draft; a separate critic LLM finds flaws; the generator revises. Repeat until the critic approves or budget is hit.",
    when: [
      "improve draft",
      "polish output",
      "review and revise",
      "second-pass quality",
      "iterative editing",
    ],
    structure:
      "Generator -> critic -> generator (with critique injected). Two-LLM loop with a hard turn cap.",
    references: [
      {
        title: "Self-Refine: Iterative Refinement with Self-Feedback",
        url: "https://arxiv.org/abs/2303.17651",
      },
    ],
  },
];

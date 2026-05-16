/**
 * Extended agent patterns — ensemble, verification, and replanning.
 * Pure data; no side effects.
 *
 * Imported by `patterns.ts` which concatenates with `patterns-core.ts`
 * to form the full catalog. Split exists to keep each file under the
 * 250-LOC ceiling.
 *
 * Wire #11: this file ALSO merges in the GenAI extended catalog from
 * `src/intelligence/genai-agents/extended-patterns.ts` (Skeleton-of-
 * Thought, Constitutional AI, RAFT, Self-Refine, Chain-of-Density,
 * GraphRAG). The merge is shape-translated (ExtendedPatternKind →
 * AgentPatternKind) and de-duplicated by `name` so the wider catalog
 * stays one source of truth.
 */

import type { AgentPattern, AgentPatternKind } from "./types.js";
import type { ExtendedPattern, ExtendedPatternKind } from "../genai-agents/extended-patterns.js";
import { EXTENDED_PATTERNS as GENAI_EXTENDED_PATTERNS } from "../genai-agents/extended-patterns.js";

/**
 * Map the GenAI catalog's `ExtendedPatternKind` to the canonical
 * `AgentPatternKind`. Choices documented for grep-audit:
 *  - `skeleton-decompose`   → branching   (two-stage parallel expansion)
 *  - `constitution-revise`  → verification (self-critique against rules)
 *  - `tuning-strategy`      → single-shot (training-time, not loop-shaped)
 *  - `self-refine`          → iterative   (generate→critique→revise)
 *  - `compression-rewrite`  → iterative   (rewrite N times for density)
 *  - `graph-augmented`      → single-shot (graph-RAG query-then-answer)
 */
function mapKind(k: ExtendedPatternKind): AgentPatternKind {
  switch (k) {
    case "skeleton-decompose":
      return "branching";
    case "constitution-revise":
      return "verification";
    case "tuning-strategy":
      return "single-shot";
    case "self-refine":
      return "iterative";
    case "compression-rewrite":
      return "iterative";
    case "graph-augmented":
      return "single-shot";
    default: {
      // Exhaustive — TS will error here if a new kind is added without
      // a mapping. Honest stub (QB #6): coerce to "single-shot" rather
      // than throwing at module load.
      const _exhaustive: never = k;
      void _exhaustive;
      return "single-shot";
    }
  }
}

/**
 * Normalise a pattern name to the catalog's strict shape:
 *   ^[A-Za-z][A-Za-z0-9-]*$
 * Spaces become hyphens; everything outside the allowed alphabet is
 * stripped. Idempotent: a name that already conforms passes through
 * unchanged. Pure function.
 */
function normaliseName(raw: string): string {
  return raw.replace(/\s+/g, "-").replace(/[^A-Za-z0-9-]/g, "");
}

/** Shape-translate an ExtendedPattern into a canonical AgentPattern. */
function translateExtended(p: ExtendedPattern): AgentPattern {
  return Object.freeze({
    name: normaliseName(p.name),
    kind: mapKind(p.kind),
    description: p.description,
    when: p.when,
    structure: p.structure,
    references: p.references,
  });
}

/** Patterns native to the agent-patterns catalog (manually curated). */
const NATIVE_EXTENDED: readonly AgentPattern[] = [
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

/**
 * GenAI extended patterns translated into canonical AgentPattern shape.
 * Wire #11: pulls EXTENDED_PATTERNS from genai-agents/extended-patterns.ts
 * into the agent-patterns catalog.
 */
const GENAI_TRANSLATED: readonly AgentPattern[] = GENAI_EXTENDED_PATTERNS.map(translateExtended);

/**
 * De-duplicate by pattern name. Native (curated) entries take precedence
 * over GenAI entries when names collide — the curated entry is the
 * authoritative one and matches the test snapshot expectations.
 * Pure function: returns a frozen new array.
 */
function dedupeByName(
  primary: readonly AgentPattern[],
  secondary: readonly AgentPattern[],
): readonly AgentPattern[] {
  const seen = new Set<string>();
  const out: AgentPattern[] = [];
  for (const p of primary) {
    const key = p.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  for (const p of secondary) {
    const key = p.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return Object.freeze(out);
}

/**
 * The final extended-pattern list: native curated entries first, then
 * GenAI-translated entries, de-duplicated by name. Imported by
 * `patterns.ts` and concatenated with PATTERNS_CORE.
 */
export const PATTERNS_EXTENDED: readonly AgentPattern[] = dedupeByName(
  NATIVE_EXTENDED,
  GENAI_TRANSLATED,
);

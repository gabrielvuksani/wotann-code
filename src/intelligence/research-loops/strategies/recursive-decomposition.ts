/**
 * Recursive Decomposition strategy — ported from LDR
 * `advanced_search_system/strategies/recursive_decomposition_strategy.py`.
 *
 * The lead agent decides for the input query: "DECOMPOSE" or
 * "SEARCH_DIRECTLY". On DECOMPOSE, it produces 2–MAX_SUBTOPICS subtasks
 * and recursively analyzes each at depth+1. On SEARCH_DIRECTLY (or
 * when MAX_RECURSION_DEPTH is reached), the strategy calls the
 * injected search provider once and synthesizes a leaf finding.
 *
 * Final synthesis aggregates per-subtask findings into a single root
 * finding while preserving the per-subtask citations on the deeper
 * findings.
 *
 * The decomposer is INJECTABLE — tests use a deterministic stub.
 * Production wires an LLM-backed planner. Recursion is bounded by
 * MAX_RECURSION_DEPTH AND a global tool-call cap (MAX_TOOL_CALLS_PER_RUN)
 * so even a pathological decomposer cannot run away.
 *
 * Source: github.com/LearningCircuit/local-deep-research
 *
 * Quality bars: QB#1, QB#2, QB#6, QB#7, QB#14.
 */

import { ResearchResultsCollector } from "../results-collector.js";
import {
  type BaseResearchStrategy,
  type ResearchContext,
  type ResearchFinding,
  type ResearchResult,
  type SearchHit,
  type StrategyStopReason,
  MAX_RECURSION_DEPTH,
  MAX_SUBTOPICS,
  MAX_TOOL_CALLS_PER_RUN,
  clampMax,
  requireProvider,
} from "./base-strategy.js";

const STRATEGY_NAME = "recursive-decomposition";

export interface DecompositionDecision {
  readonly shouldDecompose: boolean;
  readonly subtasks: readonly string[];
  readonly reasoning: string;
}

/**
 * Decide whether to decompose, and into which subtasks. Receives the
 * current depth so the decomposer can be biased against decomposing
 * near the cap. Should return at most MAX_SUBTOPICS subtasks.
 */
export type Decomposer = (query: string, depth: number) => Promise<DecompositionDecision>;

export interface RecursiveDecompositionOptions {
  readonly decomposer?: Decomposer;
  readonly maxToolCalls?: number;
  readonly maxDepth?: number;
  readonly maxSubtopics?: number;
}

interface ResolvedOptions {
  readonly maxToolCalls: number;
  readonly maxDepth: number;
  readonly maxSubtopics: number;
  readonly decomposer?: Decomposer;
}

interface RunState {
  toolCalls: number;
  stopReason: StrategyStopReason;
  collector: ResearchResultsCollector;
}

export class RecursiveDecompositionStrategy implements BaseResearchStrategy {
  readonly name = STRATEGY_NAME;
  private readonly opts: ResolvedOptions;

  constructor(options: RecursiveDecompositionOptions = {}) {
    this.opts = Object.freeze({
      maxToolCalls: clampMax(options.maxToolCalls, MAX_TOOL_CALLS_PER_RUN, MAX_TOOL_CALLS_PER_RUN),
      maxDepth: clampMax(options.maxDepth, MAX_RECURSION_DEPTH, MAX_RECURSION_DEPTH),
      maxSubtopics: clampMax(options.maxSubtopics, MAX_SUBTOPICS, MAX_SUBTOPICS),
      decomposer: options.decomposer,
    });
  }

  async run(query: string, context: ResearchContext): Promise<ResearchResult> {
    if (typeof query !== "string" || query.length === 0) {
      throw new Error("recursive-decomposition: query must be non-empty string");
    }
    const noProvider = requireProvider(context, STRATEGY_NAME);
    if (noProvider) return Object.freeze({ ...noProvider, query });

    const state: RunState = {
      toolCalls: 0,
      stopReason: "completed",
      collector: new ResearchResultsCollector(),
    };
    const rootFinding = await this.analyze(query, 0, context, state);

    return Object.freeze({
      strategy: STRATEGY_NAME,
      query,
      findings: Object.freeze<ResearchFinding[]>([rootFinding]),
      toolCalls: state.toolCalls,
      stopReason: state.stopReason,
      ok: state.stopReason !== "provider-error",
    });
  }

  /**
   * Analyze a (sub)query at a given depth. Returns a single finding
   * for this node — for decomposed nodes, the finding's content is
   * the LLM-aggregated synthesis of child findings.
   */
  private async analyze(
    query: string,
    depth: number,
    context: ResearchContext,
    state: RunState,
  ): Promise<ResearchFinding> {
    // Depth cap → direct search.
    if (depth >= this.opts.maxDepth) {
      if (state.stopReason === "completed") state.stopReason = "max-depth";
      return this.directSearch(query, depth, context, state);
    }
    if (state.toolCalls >= this.opts.maxToolCalls) {
      state.stopReason = "max-tool-calls";
      return Object.freeze({
        question: query,
        content: `[cap reached at depth ${depth}] ${query}`,
        citations: Object.freeze([]),
        depth,
      });
    }

    // Decompose? Without a decomposer we fall straight through to search.
    let decision: DecompositionDecision = {
      shouldDecompose: false,
      subtasks: [],
      reasoning: "no decomposer",
    };
    if (this.opts.decomposer) {
      try {
        decision = await this.opts.decomposer(query, depth);
      } catch {
        decision = { shouldDecompose: false, subtasks: [], reasoning: "decomposer-error" };
      }
    }

    if (!decision.shouldDecompose || decision.subtasks.length === 0) {
      return this.directSearch(query, depth, context, state);
    }

    const subtasks = decision.subtasks.slice(0, this.opts.maxSubtopics);
    const subFindings: ResearchFinding[] = [];
    for (const sub of subtasks) {
      if (state.toolCalls >= this.opts.maxToolCalls) {
        state.stopReason = "max-tool-calls";
        break;
      }
      const child = await this.analyze(sub, depth + 1, context, state);
      subFindings.push(child);
    }

    const aggregatedContent = aggregate(query, decision, subFindings, depth);
    const allCitations = subFindings.flatMap((f) => [...f.citations]);
    return Object.freeze({
      question: query,
      content: aggregatedContent,
      citations: Object.freeze(dedupeCitations(allCitations)),
      depth,
    });
  }

  private async directSearch(
    query: string,
    depth: number,
    context: ResearchContext,
    state: RunState,
  ): Promise<ResearchFinding> {
    if (state.toolCalls >= this.opts.maxToolCalls) {
      state.stopReason = "max-tool-calls";
      return Object.freeze({
        question: query,
        content: `[cap reached at depth ${depth}] ${query}`,
        citations: Object.freeze([]),
        depth,
      });
    }
    let hits: readonly SearchHit[];
    try {
      const out = await context.provider(query);
      hits = Array.isArray(out) ? out : [];
    } catch {
      state.stopReason = "provider-error";
      return Object.freeze({
        question: query,
        content: `[provider-error] ${query}`,
        citations: Object.freeze([]),
        depth,
      });
    }
    state.toolCalls += 1;

    const startSize = state.collector.size();
    state.collector.addResults(hits, `depth-${depth}`);
    const newCitations = state.collector.citations().slice(startSize);

    const summary = summarizeHits(query, hits);
    return Object.freeze({
      question: query,
      content: summary,
      citations: Object.freeze(newCitations),
      depth,
    });
  }
}

// ── Helpers ─────────────────────────────────────────────────────────

function aggregate(
  query: string,
  decision: DecompositionDecision,
  subFindings: readonly ResearchFinding[],
  depth: number,
): string {
  const lines: string[] = [];
  lines.push(`# ${query} (depth ${depth})`);
  lines.push(`Decomposed into ${subFindings.length} subtask(s): ${decision.reasoning}`);
  for (let i = 0; i < subFindings.length; i++) {
    const sf = subFindings[i];
    if (!sf) continue;
    lines.push(`\n## Subtask ${i + 1}: ${sf.question}`);
    lines.push(sf.content);
  }
  return lines.join("\n");
}

function summarizeHits(query: string, hits: readonly SearchHit[]): string {
  if (hits.length === 0) return `No results for: ${query}`;
  const lines: string[] = [`### ${query}`];
  for (const h of hits.slice(0, 8)) lines.push(`- ${h.title}: ${h.snippet}`);
  return lines.join("\n");
}

function dedupeCitations<T extends { readonly index: number }>(cits: readonly T[]): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  for (const c of cits) {
    if (seen.has(c.index)) continue;
    seen.add(c.index);
    out.push(c);
  }
  return out;
}

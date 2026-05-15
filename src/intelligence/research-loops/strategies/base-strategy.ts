/**
 * Base research strategy contract — ported from
 * LearningCircuit/local-deep-research `advanced_search_system/strategies/base_strategy.py`.
 *
 * Defines the common interface that every strategy in this directory
 * implements. Strategies are constructed with an INJECTABLE search
 * provider so the test harness can prove the contract with a stub
 * (QB #2 honest stubs / QB #11 sibling-site composition).
 *
 * Source: github.com/LearningCircuit/local-deep-research
 * Strategies ported in this batch:
 *   - langgraph-agent     parallel subagents + shared collector
 *   - dual-confidence     high/medium/rejected pools
 *   - recursive-decomposition  hierarchical subtask fan-out
 *   - parallel-constrained  parallel branches under a shared budget
 *
 * Quality bars:
 *   QB #1   immutable — every result is Object.freeze'd
 *   QB #2   injectable provider — strategies don't bake a backend
 *   QB #6   honest stubs — missing provider yields stop="no-provider"
 *   QB #7   per-call state — no module globals
 *   QB #14  verification — covered in tests/.../strategies/*.test.ts
 *   QB #19  no zombie instances — every strategy is exercised in tests
 *
 * The 50-iteration GraphRecursionError cap from LDR's langgraph_agent is
 * shared as MAX_TOOL_CALLS_PER_RUN here so no strategy ships a runaway
 * loop. Subclasses MAY lower it but MUST NOT raise it without an audit.
 */

// ── Shared constants ─────────────────────────────────────────────────

/**
 * Hard ceiling on tool calls / search invocations per strategy run.
 * Mirrors LDR's `DEFAULT_MAX_ITERATIONS = 50` from langgraph_agent_strategy.py.
 * Strategies that loop MUST honor this — even if their per-step caller
 * asks for more, the runner clamps to this value.
 */
export const MAX_TOOL_CALLS_PER_RUN = 50;

/** Hard ceiling on recursion depth — protects recursive-decomposition. */
export const MAX_RECURSION_DEPTH = 5;

/** Hard ceiling on fan-out width for parallel/decomposition strategies. */
export const MAX_SUBTOPICS = 8;

/** Maximum number of subagents we'll launch concurrently. */
export const MAX_SUBAGENT_WORKERS = 4;

// ── Provider contract ───────────────────────────────────────────────

/** One search hit returned by the injected provider. */
export interface SearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  /** Optional engine identifier for citation grouping. */
  readonly sourceEngine?: string;
}

/**
 * Injected search backend. Returns an arbitrary number of hits for a
 * single query. Tests inject a stub; production wires DuckDuckGo /
 * SearXNG / DeepResearch via deep-research.ts.
 *
 * Why a callback (not a class)? Strategies should compose with any
 * backend the host wires, including in-memory stubs. The contract is
 * the smallest thing it can be.
 */
export type SearchProvider = (query: string) => Promise<readonly SearchHit[]>;

// ── Findings ────────────────────────────────────────────────────────

/** Confidence bucket — used by dual-confidence + others. */
export type ConfidenceLevel = "high" | "medium" | "rejected";

/** One citation backed by a numbered index. Indices come from the collector. */
export interface ResearchCitation {
  readonly index: number;
  readonly hit: SearchHit;
  /** Confidence label for dual-confidence; "high" by default. */
  readonly confidence: ConfidenceLevel;
}

/** One unit of synthesized output from a strategy. */
export interface ResearchFinding {
  readonly question: string;
  readonly content: string;
  readonly citations: readonly ResearchCitation[];
  /** For decomposition strategies — depth at which this finding was produced. */
  readonly depth?: number;
}

// ── Context + Result ────────────────────────────────────────────────

export interface ResearchContext {
  readonly provider: SearchProvider;
  /** Wall-clock now-ms; injectable for deterministic tests. */
  readonly now?: () => number;
  /** Optional strategy-specific overrides (max iters, depth, etc.). */
  readonly overrides?: Readonly<Record<string, number>>;
}

export type StrategyStopReason =
  | "completed"
  | "max-tool-calls"
  | "max-depth"
  | "no-provider"
  | "provider-error"
  | "no-results";

export interface ResearchResult {
  readonly strategy: string;
  readonly query: string;
  readonly findings: readonly ResearchFinding[];
  readonly toolCalls: number;
  readonly stopReason: StrategyStopReason;
  readonly ok: boolean;
}

// ── Strategy contract ───────────────────────────────────────────────

/**
 * Every strategy implements `run(query, context)`. The runner is a
 * plain async function, not a class, so it composes naturally with
 * the existing helpers in `research-loops/` (budgeted-research, etc.).
 *
 * Implementations MUST:
 *   1. Honor MAX_TOOL_CALLS_PER_RUN (or a lower per-strategy cap).
 *   2. Return findings even when the cap fires (never empty hands).
 *   3. Return `ok=false` + a meaningful stopReason on real failure.
 *   4. Set `strategy` to a stable, kebab-case identifier.
 */
export interface BaseResearchStrategy {
  readonly name: string;
  run(query: string, context: ResearchContext): Promise<ResearchResult>;
}

// ── Shared validation helpers ───────────────────────────────────────

export function requireProvider(context: ResearchContext, strategy: string): ResearchResult | null {
  if (typeof context.provider !== "function") {
    return Object.freeze({
      strategy,
      query: "",
      findings: Object.freeze<ResearchFinding[]>([]),
      toolCalls: 0,
      stopReason: "no-provider" as const,
      ok: false,
    });
  }
  return null;
}

export function clampMax(value: number | undefined, cap: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return Math.min(fallback, cap);
  return Math.min(Math.floor(value), cap);
}

export function emptyResult(
  strategy: string,
  query: string,
  reason: StrategyStopReason,
): ResearchResult {
  return Object.freeze({
    strategy,
    query,
    findings: Object.freeze<ResearchFinding[]>([]),
    toolCalls: 0,
    stopReason: reason,
    ok: false,
  });
}

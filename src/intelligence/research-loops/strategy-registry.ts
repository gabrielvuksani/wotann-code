/**
 * Strategy registry — names → strategy constructors, plus a high-level
 * `runResearchPipeline` that threads domain classification, pattern
 * selection, budgeted execution, and reflective scoring into one call.
 *
 * The registry exposes:
 *   - RESEARCH_STRATEGIES: a frozen map of name → factory
 *   - getStrategy(name): returns a fresh instance or null
 *   - runResearchPipeline(query, context, options):
 *       classifyDomain → pickPattern → pickStrategy → budgeted run with
 *       optional reflection. This is the production wire for the four
 *       previously-zombie modules: domain-router, design-patterns,
 *       budgeted-research, reflective-dialog.
 *
 * Strategies are constructed lazily so each call gets a fresh
 * collector / counter (QB #7 per-call state — never share instances
 * across runs).
 *
 * Quality bars: QB#1 frozen registry, QB#6 honest stubs, QB#7 fresh
 * instance per call, QB#11 sibling-site composition, QB#14 verified
 * in strategy-registry.test.ts and research-loops-cluster.test.ts,
 * QB#19 every module here has a production importer.
 */

import type {
  BaseResearchStrategy,
  ResearchContext,
  ResearchResult,
} from "./strategies/base-strategy.js";
import { LangGraphAgentStrategy } from "./strategies/langgraph-agent.js";
import { DualConfidenceStrategy, type ConfidenceScorer } from "./strategies/dual-confidence.js";
import { RecursiveDecompositionStrategy } from "./strategies/recursive-decomposition.js";
import { ParallelConstrainedStrategy } from "./strategies/parallel-constrained.js";
import {
  classify,
  type Classification,
  type ClassifyOptions,
  type Domain,
} from "./domain-router.js";
import { selectPattern, type PatternSelection, type PatternId } from "./design-patterns.js";
import {
  runBudgetedResearch,
  type BudgetedResearchResult,
  type ResearchRunner,
} from "./budgeted-research.js";
import { ReflectiveDialog, type Reflector } from "./reflective-dialog.js";

/** Factory keyed by strategy name. */
export type StrategyFactory = () => BaseResearchStrategy;

export const STRATEGY_NAMES = Object.freeze([
  "langgraph-agent",
  "dual-confidence",
  "recursive-decomposition",
  "parallel-constrained",
] as const);

export type StrategyName = (typeof STRATEGY_NAMES)[number];

/**
 * Frozen registry: name → factory. Each factory returns a fresh
 * strategy instance so callers cannot accidentally share state
 * across runs.
 *
 * `parallel-constrained` requires a `slots` config — the default
 * factory builds it with a single slot equal to the query at run
 * time; callers who want richer constraint coverage should construct
 * `ParallelConstrainedStrategy` directly.
 */
export const RESEARCH_STRATEGIES: Readonly<Record<StrategyName, StrategyFactory>> = Object.freeze({
  "langgraph-agent": () => new LangGraphAgentStrategy(),
  "dual-confidence": () => new DualConfidenceStrategy(),
  "recursive-decomposition": () => new RecursiveDecompositionStrategy(),
  "parallel-constrained": () => new ParallelConstrainedStrategy({ slots: [{ query: "default" }] }),
});

/**
 * Return a fresh instance of the named strategy, or null if unknown.
 * Never throws on unknown names — caller decides whether to surface
 * the miss.
 */
export function getStrategy(name: string): BaseResearchStrategy | null {
  if (!isKnownStrategy(name)) return null;
  const factory = RESEARCH_STRATEGIES[name];
  return factory();
}

export function isKnownStrategy(name: string): name is StrategyName {
  return (STRATEGY_NAMES as readonly string[]).includes(name);
}

/** List all available strategy names. Frozen at module load. */
export function listStrategies(): readonly StrategyName[] {
  return STRATEGY_NAMES;
}

// ── Domain + Pattern → Strategy Routing ───────────────────────────

/**
 * Default strategy choice given a domain and a design pattern.
 * Deterministic; no LLM call. Each combination maps to one of the four
 * canonical strategies. Callers can override via `pipelineOptions.strategy`.
 *
 * Pattern dominates: Critic-Refine/Self-Consistency prefer
 * dual-confidence (evidence-weighted), Plan-and-Execute prefers
 * recursive-decomposition (hierarchical fan-out), Tree-of-Thought
 * prefers parallel-constrained (branching), ReAct falls back to
 * langgraph-agent. Domain influences the tiebreakers (science +
 * Critic-Refine biases harder toward dual-confidence; coding +
 * ReAct stays on langgraph-agent).
 */
export function pickStrategyFor(domain: Domain, pattern: PatternId): StrategyName {
  switch (pattern) {
    case "Critic-Refine":
    case "Self-Consistency":
      return "dual-confidence";
    case "Plan-and-Execute":
      return "recursive-decomposition";
    case "Tree-of-Thought":
      return "parallel-constrained";
    case "ReAct":
    default:
      // Domain bias on ReAct: science → dual-confidence (citations matter),
      // everything else → langgraph-agent.
      return domain === "science" ? "dual-confidence" : "langgraph-agent";
  }
}

// ── Pipeline ─────────────────────────────────────────────────────

export interface ResearchPipelineOptions {
  /** Override the auto-picked strategy. */
  readonly strategy?: StrategyName;
  /** LLM tiebreaker for ambiguous domain classification. */
  readonly classifyOptions?: ClassifyOptions;
  /** Optional scorer for the dual-confidence strategy. */
  readonly confidenceScorer?: ConfidenceScorer;
  /** Optional reflector (reflective-dialog) — runs once after the strategy. */
  readonly reflector?: Reflector;
  /** Iteration cap for budgeted wrapper. Default 1 (single strategy run). */
  readonly maxIterations?: number;
  /** Wall-clock cap for budgeted wrapper. Default 60s. */
  readonly maxWallClockMs?: number;
  /** USD cap for budgeted wrapper. Optional. */
  readonly maxUsd?: number;
  /** Cost reader for budget; default returns 0. */
  readonly costReader?: () => number;
  /** Injectable clock; default Date.now. */
  readonly now?: () => number;
}

export interface ResearchPipelineResult {
  readonly query: string;
  readonly classification: Classification;
  readonly patternSelection: PatternSelection;
  readonly strategyName: StrategyName;
  readonly strategyResult: ResearchResult;
  readonly budgetedResult: BudgetedResearchResult;
  /** Reflection turn output, if a reflector was wired. null otherwise. */
  readonly reflection: {
    readonly score: number;
    readonly strategy: string;
  } | null;
  readonly ok: boolean;
}

/**
 * Run the full pipeline:
 *   1. classify(query) via domain-router
 *   2. selectPattern(query) via design-patterns
 *   3. pickStrategyFor(domain, pattern) → strategy name
 *   4. runBudgetedResearch wraps a single strategy invocation under
 *      iteration/wall-clock/usd caps (budgeted-research)
 *   5. If a reflector is wired, ReflectiveDialog runs one assistant +
 *      reflect cycle on the strategy summary (reflective-dialog)
 *
 * Honest failure modes (QB#6):
 *   - Empty query → throws (matches base-strategy / domain-router).
 *   - Strategy run errors are surfaced via strategyResult.ok=false; the
 *     pipeline never silently invents content.
 *   - Reflection failures are captured as reflection=null and ok=false.
 *
 * Per-call state (QB#7): every invocation builds its own strategy
 * instance + ReflectiveDialog, never shares with concurrent callers.
 */
export async function runResearchPipeline(
  query: string,
  context: ResearchContext,
  options: ResearchPipelineOptions = {},
): Promise<ResearchPipelineResult> {
  if (typeof query !== "string" || query.length === 0) {
    throw new Error("strategy-registry: query must be non-empty string");
  }

  const classification = await classify(query, options.classifyOptions ?? {});
  const patternSelection = selectPattern(query);
  const strategyName =
    options.strategy ?? pickStrategyFor(classification.domain, patternSelection.pattern.id);

  // Build a fresh strategy instance per call.
  const strategy =
    strategyName === "dual-confidence" && options.confidenceScorer
      ? new DualConfidenceStrategy({ scorer: options.confidenceScorer })
      : RESEARCH_STRATEGIES[strategyName]();

  // Wrap the single strategy invocation inside the budgeted-research
  // loop so iteration/wall-clock/usd caps apply uniformly across the
  // 4 strategies. Default to 1 iteration: one strategy run = one shot.
  let capturedResult: ResearchResult | null = null;
  const runner: ResearchRunner = async () => {
    const sr = await strategy.run(query, context);
    capturedResult = sr;
    return Object.freeze({
      content: sr.findings.map((f) => f.content).join("\n\n") || "[empty strategy output]",
      done: true,
    });
  };

  const budgetedResult = await runBudgetedResearch({
    query,
    maxIterations: options.maxIterations ?? 1,
    maxWallClockMs: options.maxWallClockMs ?? 60_000,
    ...(options.maxUsd !== undefined ? { maxUsd: options.maxUsd } : {}),
    runner,
    ...(options.costReader ? { costReader: options.costReader } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  // Fallback: if budgeted exited before the runner produced a result,
  // synthesize an empty strategy result so downstream readers don't
  // hit `null`. Honest stub — ok=false carries the truth.
  const strategyResult: ResearchResult =
    capturedResult ??
    Object.freeze({
      strategy: strategyName,
      query,
      findings: [],
      toolCalls: 0,
      stopReason: "no-results",
      ok: false,
    });

  // Reflection step (reflective-dialog) — only if caller provides a
  // reflector. The dialog gets one user turn (the query) + one
  // assistant turn (strategy summary); cadence=1 emits a reflect
  // turn immediately.
  let reflection: ResearchPipelineResult["reflection"] = null;
  if (options.reflector) {
    try {
      const dialog = new ReflectiveDialog({
        reflectionCadence: 1,
        reflector: options.reflector,
      });
      dialog.addUser(query);
      const summary = strategyResult.findings.map((f) => f.content).join("\n\n") || "[no findings]";
      const out = await dialog.addAssistant(summary);
      if (
        out.reflectTurn &&
        typeof out.reflectTurn.score === "number" &&
        out.reflectTurn.strategy
      ) {
        reflection = Object.freeze({
          score: out.reflectTurn.score,
          strategy: out.reflectTurn.strategy,
        });
      }
    } catch {
      // Honest failure (QB#6): reflection failed; ok flag below records it.
      reflection = null;
    }
  }

  const ok =
    strategyResult.ok && budgetedResult.ok && (options.reflector ? reflection !== null : true);

  return Object.freeze({
    query,
    classification,
    patternSelection,
    strategyName,
    strategyResult,
    budgetedResult,
    reflection,
    ok,
  });
}

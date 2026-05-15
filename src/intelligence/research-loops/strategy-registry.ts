/**
 * Strategy registry — names → strategy constructors.
 *
 * The registry exposes:
 *   - RESEARCH_STRATEGIES: a frozen map of name → factory
 *   - getStrategy(name): returns a fresh instance or null
 *
 * Strategies are constructed lazily so each call gets a fresh
 * collector / counter (QB #7 per-call state — never share instances
 * across runs).
 *
 * Wire-in to the existing /research skill is INTENTIONALLY out of
 * scope for this commit; see the follow-up PR.
 *
 * Quality bars: QB#1 frozen registry, QB#7 fresh instance per call,
 * QB#14 verified in strategy-registry.test.ts.
 */

import type { BaseResearchStrategy } from "./strategies/base-strategy.js";
import { LangGraphAgentStrategy } from "./strategies/langgraph-agent.js";
import { DualConfidenceStrategy } from "./strategies/dual-confidence.js";
import { RecursiveDecompositionStrategy } from "./strategies/recursive-decomposition.js";
import { ParallelConstrainedStrategy } from "./strategies/parallel-constrained.js";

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

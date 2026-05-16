/**
 * research-loops cluster tests — verifies the 4-zombie wire:
 *   strategy-registry.runResearchPipeline threads:
 *     domain-router (classify) →
 *     design-patterns (selectPattern) →
 *     RESEARCH_STRATEGIES (one of 4 strategies, picked from domain+pattern) →
 *     budgeted-research (caps wrapper) →
 *     reflective-dialog (optional reflection turn)
 *
 * Plus: DualConfidenceStrategy accepts an injectable reflector that
 * appends a reflection block to the synthesized finding.
 *
 * Quality bars: QB#1 immutable results, QB#6 honest stubs when scorer
 * or reflector is missing, QB#7 per-call state, QB#14 verified here,
 * QB#19 every module has a production importer (this file proves it).
 */

import { describe, it, expect } from "vitest";
import {
  RESEARCH_STRATEGIES,
  STRATEGY_NAMES,
  getStrategy,
  isKnownStrategy,
  listStrategies,
  pickStrategyFor,
  runResearchPipeline,
  type StrategyName,
  type ResearchPipelineResult,
} from "../../src/intelligence/research-loops/strategy-registry.js";
import type {
  ResearchContext,
  SearchHit,
  SearchProvider,
} from "../../src/intelligence/research-loops/strategies/base-strategy.js";
import type { Reflector } from "../../src/intelligence/research-loops/reflective-dialog.js";
import { DualConfidenceStrategy } from "../../src/intelligence/research-loops/strategies/dual-confidence.js";
import type { ConfidenceScorer } from "../../src/intelligence/research-loops/strategies/dual-confidence.js";

// ── Fixtures ─────────────────────────────────────────────────────

const stubHit = (url: string, i: number): SearchHit => ({
  title: `H${i}`,
  url,
  snippet: `S${i}`,
});

const stubProvider: SearchProvider = async (q) => [
  stubHit(`https://example.com/${encodeURIComponent(q)}/1`, 1),
  stubHit(`https://example.com/${encodeURIComponent(q)}/2`, 2),
];

const baseCtx = (provider: SearchProvider = stubProvider): ResearchContext => ({
  provider,
});

const okScorer: ConfidenceScorer = async () => ({ positive: 0.9, negative: 0.05 });

const fixedReflector: Reflector = async (input) =>
  Object.freeze({
    score: 0.8,
    strategy: `reviewed cycle=${input.cycleNumber}, turns=${input.priorTurns.length}`,
  });

// ── Backward compat — existing registry contract must still hold ─

describe("strategy-registry (legacy contract intact)", () => {
  it("declares the 4 canonical strategies", () => {
    expect(new Set(STRATEGY_NAMES)).toEqual(
      new Set(["langgraph-agent", "dual-confidence", "recursive-decomposition", "parallel-constrained"]),
    );
  });

  it("getStrategy returns instances of BaseResearchStrategy for every name", () => {
    for (const name of STRATEGY_NAMES) {
      const strat = getStrategy(name);
      expect(strat).not.toBeNull();
      expect(typeof strat?.run).toBe("function");
    }
  });

  it("isKnownStrategy + listStrategies behave", () => {
    expect(isKnownStrategy("dual-confidence")).toBe(true);
    expect(isKnownStrategy("nope")).toBe(false);
    expect(new Set(listStrategies())).toEqual(new Set(STRATEGY_NAMES));
  });

  it("RESEARCH_STRATEGIES is frozen — registry is read-only", () => {
    expect(Object.isFrozen(RESEARCH_STRATEGIES)).toBe(true);
  });
});

// ── Wire #1+#2: domain-router → design-patterns → pickStrategyFor ─

describe("pickStrategyFor (domain + pattern → strategy)", () => {
  it("Plan-and-Execute → recursive-decomposition", () => {
    expect(pickStrategyFor("general", "Plan-and-Execute")).toBe("recursive-decomposition");
  });
  it("Tree-of-Thought → parallel-constrained", () => {
    expect(pickStrategyFor("coding", "Tree-of-Thought")).toBe("parallel-constrained");
  });
  it("Critic-Refine → dual-confidence", () => {
    expect(pickStrategyFor("coding", "Critic-Refine")).toBe("dual-confidence");
  });
  it("Self-Consistency → dual-confidence", () => {
    expect(pickStrategyFor("general", "Self-Consistency")).toBe("dual-confidence");
  });
  it("ReAct + science → dual-confidence (citation bias)", () => {
    expect(pickStrategyFor("science", "ReAct")).toBe("dual-confidence");
  });
  it("ReAct + coding → langgraph-agent (default)", () => {
    expect(pickStrategyFor("coding", "ReAct")).toBe("langgraph-agent");
  });
  it("every (domain,pattern) pair returns a registered strategy", () => {
    const domains = ["coding", "finance", "science", "general"] as const;
    const patterns = [
      "ReAct",
      "Plan-and-Execute",
      "Critic-Refine",
      "Self-Consistency",
      "Tree-of-Thought",
    ] as const;
    for (const d of domains) {
      for (const p of patterns) {
        const s: StrategyName = pickStrategyFor(d, p);
        expect(STRATEGY_NAMES).toContain(s);
      }
    }
  });
});

// ── Wire #3+#4: runResearchPipeline threads all four zombies ─────

describe("runResearchPipeline — domain-router + design-patterns + budgeted-research wired", () => {
  it("classifies query, selects pattern, runs strategy under budgeted caps", async () => {
    const r: ResearchPipelineResult = await runResearchPipeline(
      "search for a typescript debug technique to fix this stacktrace",
      baseCtx(),
    );
    // Domain router heard "typescript debug stacktrace" → coding.
    expect(r.classification.domain).toBe("coding");
    // Design-patterns heard "search/explore" → ReAct (default).
    expect(r.patternSelection.pattern.id).toBe("ReAct");
    // (coding, ReAct) → langgraph-agent.
    expect(r.strategyName).toBe("langgraph-agent");
    // Strategy ran and produced findings.
    expect(r.strategyResult.findings.length).toBeGreaterThan(0);
    // Budgeted wrapper ran exactly the runner once (done=true short-circuit).
    expect(r.budgetedResult.findings.length).toBe(1);
    expect(r.budgetedResult.stopReason).toBe("completed");
    // No reflector → reflection stays null.
    expect(r.reflection).toBe(null);
    expect(r.ok).toBe(true);
  });

  it("respects an explicit strategy override", async () => {
    const r = await runResearchPipeline("hello world", baseCtx(), {
      strategy: "dual-confidence",
    });
    expect(r.strategyName).toBe("dual-confidence");
  });

  it("rejects empty query (QB#6 honest failure)", async () => {
    await expect(runResearchPipeline("", baseCtx())).rejects.toThrow(/non-empty/);
  });

  it("freezes the returned result (QB#1 immutable)", async () => {
    const r = await runResearchPipeline("anything", baseCtx());
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("propagates strategy ok=false when no provider is wired (QB#6)", async () => {
    const r = await runResearchPipeline("hello world", {
      provider: undefined as unknown as SearchProvider,
    });
    expect(r.strategyResult.ok).toBe(false);
    expect(r.strategyResult.stopReason).toBe("no-provider");
    // Pipeline ok=false because strategy failed.
    expect(r.ok).toBe(false);
  });
});

// ── Wire #5: reflective-dialog inside runResearchPipeline ─────────

describe("runResearchPipeline — reflective-dialog wired", () => {
  it("runs the injected reflector once and surfaces its score+strategy", async () => {
    const r = await runResearchPipeline("how to refine code review feedback", baseCtx(), {
      strategy: "dual-confidence",
      confidenceScorer: okScorer,
      reflector: fixedReflector,
    });
    expect(r.reflection).not.toBe(null);
    expect(r.reflection?.score).toBe(0.8);
    expect(r.reflection?.strategy).toMatch(/reviewed cycle=1/);
    // ok=true: strategy ran, budget ran, reflection ran.
    expect(r.ok).toBe(true);
  });

  it("ok=false when reflector throws (QB#6 honest failure)", async () => {
    const angryReflector: Reflector = async () => {
      throw new Error("reflector down");
    };
    const r = await runResearchPipeline("verify this answer", baseCtx(), {
      strategy: "dual-confidence",
      confidenceScorer: okScorer,
      reflector: angryReflector,
    });
    expect(r.reflection).toBe(null);
    expect(r.ok).toBe(false);
  });
});

// ── Wire #6: DualConfidenceStrategy.opts.reflector ───────────────

describe("DualConfidenceStrategy reflector option", () => {
  it("appends a Reflection block to the finding content when reflector is wired", async () => {
    const strat = new DualConfidenceStrategy({
      scorer: okScorer,
      reflector: fixedReflector,
    });
    const result = await strat.run("citation-quality question", baseCtx());
    expect(result.ok).toBe(true);
    expect(result.findings.length).toBe(1);
    const f = result.findings[0];
    if (!f) throw new Error("expected finding");
    expect(f.content).toMatch(/## Reflection/);
    expect(f.content).toMatch(/score=0\.80/);
    expect(f.content).toMatch(/reviewed cycle=1/);
  });

  it("omits the Reflection block when no reflector is wired (QB#6 honest stub)", async () => {
    const strat = new DualConfidenceStrategy({ scorer: okScorer });
    const result = await strat.run("plain answer", baseCtx());
    expect(result.ok).toBe(true);
    const f = result.findings[0];
    if (!f) throw new Error("expected finding");
    expect(f.content).not.toMatch(/## Reflection/);
  });

  it("falls back to base content when reflector throws (no fabricated score)", async () => {
    const strat = new DualConfidenceStrategy({
      scorer: okScorer,
      reflector: async () => {
        throw new Error("nope");
      },
    });
    const result = await strat.run("graceful failure", baseCtx());
    expect(result.ok).toBe(true);
    const f = result.findings[0];
    if (!f) throw new Error("expected finding");
    expect(f.content).not.toMatch(/## Reflection/);
  });
});

// ── Per-call state guarantee (QB#7) ──────────────────────────────

describe("per-call state isolation", () => {
  it("two concurrent runResearchPipeline calls do not share state", async () => {
    const [a, b] = await Promise.all([
      runResearchPipeline("debug a typescript stacktrace", baseCtx()),
      runResearchPipeline("read a 10-k filing for revenue", baseCtx()),
    ]);
    expect(a.classification.domain).toBe("coding");
    expect(b.classification.domain).toBe("finance");
    expect(a.strategyResult).not.toBe(b.strategyResult);
  });
});

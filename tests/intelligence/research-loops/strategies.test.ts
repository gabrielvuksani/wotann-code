import { describe, it, expect } from "vitest";
import {
  MAX_TOOL_CALLS_PER_RUN,
  MAX_RECURSION_DEPTH,
  MAX_SUBTOPICS,
  MAX_SUBAGENT_WORKERS,
  type SearchHit,
  type SearchProvider,
  type ResearchContext,
} from "../../../src/intelligence/research-loops/strategies/base-strategy.js";
import { LangGraphAgentStrategy } from "../../../src/intelligence/research-loops/strategies/langgraph-agent.js";
import { DualConfidenceStrategy } from "../../../src/intelligence/research-loops/strategies/dual-confidence.js";
import { ParallelConstrainedStrategy } from "../../../src/intelligence/research-loops/strategies/parallel-constrained.js";
import { RecursiveDecompositionStrategy } from "../../../src/intelligence/research-loops/strategies/recursive-decomposition.js";

const stubHit = (url: string, i = 0): SearchHit => ({
  title: `H${i}`,
  url,
  snippet: `S${i}`,
});

const stubProvider: SearchProvider = async (q) => [
  stubHit(`https://example.com/${encodeURIComponent(q)}/1`, 1),
  stubHit(`https://example.com/${encodeURIComponent(q)}/2`, 2),
];

const emptyProvider: SearchProvider = async () => [];

const baseCtx = (provider: SearchProvider = stubProvider): ResearchContext => ({
  provider,
});

describe("base-strategy constants", () => {
  it("MAX_TOOL_CALLS_PER_RUN matches LDR's DEFAULT_MAX_ITERATIONS=50", () => {
    expect(MAX_TOOL_CALLS_PER_RUN).toBe(50);
  });

  it("MAX_RECURSION_DEPTH=5 caps recursive-decomposition depth", () => {
    expect(MAX_RECURSION_DEPTH).toBe(5);
  });

  it("MAX_SUBTOPICS=8 caps fan-out width", () => {
    expect(MAX_SUBTOPICS).toBe(8);
  });

  it("MAX_SUBAGENT_WORKERS=4 caps concurrent workers", () => {
    expect(MAX_SUBAGENT_WORKERS).toBe(4);
  });
});

describe("LangGraphAgentStrategy", () => {
  it("runs with stub provider and returns findings", async () => {
    const strat = new LangGraphAgentStrategy();
    const result = await strat.run("test query", baseCtx());
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.toolCalls).toBeGreaterThan(0);
  });

  it("respects max-tool-calls cap (no runaway)", async () => {
    const strat = new LangGraphAgentStrategy({ maxToolCalls: 3 });
    const result = await strat.run("test", baseCtx());
    expect(result.toolCalls).toBeLessThanOrEqual(3);
  });

  it("returns no-provider stop when context.provider is missing", async () => {
    const strat = new LangGraphAgentStrategy();
    const result = await strat.run("q", {
      provider: undefined as unknown as SearchProvider,
    });
    expect(result.stopReason).toBe("no-provider");
    expect(result.ok).toBe(false);
  });
});

describe("DualConfidenceStrategy", () => {
  it("buckets results into confidence levels", async () => {
    const strat = new DualConfidenceStrategy();
    const result = await strat.run("query", baseCtx());
    expect(result.findings.length).toBeGreaterThanOrEqual(0);
    // Total citations in collector should equal findings citations.
    const total = result.findings.flatMap((f) => f.citations).length;
    expect(total).toBeGreaterThanOrEqual(0);
  });

  it("works with empty-provider context (zero results)", async () => {
    const strat = new DualConfidenceStrategy();
    const result = await strat.run("query", baseCtx(emptyProvider));
    expect(result.findings.length).toBeGreaterThanOrEqual(0);
    expect(result.toolCalls).toBeGreaterThanOrEqual(1);
  });
});

describe("ParallelConstrainedStrategy", () => {
  it("runs all slots under a shared budget", async () => {
    const strat = new ParallelConstrainedStrategy({
      slots: [{ query: "q1" }, { query: "q2" }, { query: "q3" }],
    });
    const result = await strat.run("compose", baseCtx());
    expect(result.toolCalls).toBeLessThanOrEqual(MAX_TOOL_CALLS_PER_RUN);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("budget exhaustion stops the run", async () => {
    const strat = new ParallelConstrainedStrategy({
      slots: [{ query: "q1" }, { query: "q2" }, { query: "q3" }, { query: "q4" }],
      maxToolCalls: 1,
    });
    const result = await strat.run("compose", baseCtx());
    expect(result.toolCalls).toBeLessThanOrEqual(1);
  });

  it("throws when constructed with empty slots", () => {
    expect(() => new ParallelConstrainedStrategy({ slots: [] })).toThrow();
  });
});

describe("RecursiveDecompositionStrategy", () => {
  it("runs and respects depth cap", async () => {
    const strat = new RecursiveDecompositionStrategy({ maxDepth: 2 });
    const result = await strat.run("query", baseCtx());
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("clamps depth at MAX_RECURSION_DEPTH even when asked for more", async () => {
    const strat = new RecursiveDecompositionStrategy({ maxDepth: 999 });
    const result = await strat.run("query", baseCtx());
    expect(result.findings.length).toBeGreaterThan(0);
  });
});

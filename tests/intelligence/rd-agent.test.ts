/**
 * Tests for rd-agent (resurrected from sprint-2 deletion).
 *
 * Coverage (≥6 cases):
 *  1. Happy path — generator yields running + completed for each step.
 *  2. Evaluate "keep" surfaces in the final report's bestResult.
 *  3. Failed experiments fall back honestly to result:"discard" (QB#6).
 *  4. RDAgent.reset() drops state and keeps QB#7 (per-call isolation).
 *  5. runResearchCandidate() empty candidates returns frozen empty report.
 *  6. runResearchCandidate() keeps positive-metric variants by default.
 *  7. runResearchCandidate() respects custom evaluate function.
 *  8. RDReport is frozen (QB#1).
 */

import { describe, it, expect } from "vitest";

import {
  RDAgent,
  runResearchCandidate,
  type RDExperiment,
  type ResearchCandidate,
} from "../../src/intelligence/rd-agent.js";

describe("RDAgent — research/development loops", () => {
  it("yields running + completed for each loop step (happy path)", async () => {
    let tick = 0;
    const clock = () => 1_000 + tick++;
    const agent = new RDAgent({ maxExperiments: 2, clock });

    const seen: RDExperiment[] = [];
    for await (const exp of agent.runLoop(
      "improve recall",
      async (ctx) => `hypothesis-derived-from(${ctx.length})`,
      async () => ({ accuracy: 0.9 }),
      () => "keep",
    )) {
      seen.push(exp);
    }

    // 2 hypothesis iterations × 2 yields (running + completed) = 4 events.
    expect(seen.length).toBe(4);
    expect(seen[0]!.status).toBe("running");
    expect(seen[1]!.status).toBe("completed");
    expect(seen[1]!.result).toBe("keep");
  });

  it("captures the best kept experiment in getReport", async () => {
    const agent = new RDAgent({ maxExperiments: 3 });
    const calls: number[] = [];
    let runIdx = 0;
    for await (const _e of agent.runLoop(
      "max throughput",
      async () => `try-${runIdx++}`,
      async () => {
        calls.push(runIdx);
        return { rps: runIdx * 10 };
      },
      () => "keep",
    )) {
      void _e;
    }

    const report = agent.getReport("max throughput");
    expect(report.bestResult).not.toBeNull();
    expect(report.bestResult?.metrics.rps).toBeGreaterThan(0);
    expect(report.experiments.length).toBe(3);
  });

  it("records failed experiments as discard (QB#6 honest fallback)", async () => {
    const agent = new RDAgent({ maxExperiments: 1 });
    const events: RDExperiment[] = [];
    for await (const e of agent.runLoop(
      "fail-test",
      async () => "h",
      async () => {
        throw new Error("synthetic failure");
      },
      () => "keep",
    )) {
      events.push(e);
    }
    const failed = events.find((e) => e.status === "failed");
    expect(failed).toBeDefined();
    expect(failed!.result).toBe("discard");
    expect(failed!.notes).toContain("synthetic failure");
  });

  it("reset() clears state (QB#7 per-call isolation)", async () => {
    const agent = new RDAgent({ maxExperiments: 2 });
    for await (const _e of agent.runLoop(
      "obj",
      async () => "h",
      async () => ({ x: 1 }),
      () => "keep",
    )) {
      void _e;
    }
    // 2 maxExperiments means the experiments array holds 2 final
    // records (each `running` slot is replaced in-place by `completed`).
    expect(agent.getExperiments().length).toBe(2);
    agent.reset();
    expect(agent.getExperiments().length).toBe(0);
  });
});

describe("runResearchCandidate — adapter used by harness-evolver", () => {
  it("returns a frozen empty report for an empty candidate list (QB#6)", async () => {
    const result = await runResearchCandidate({
      objective: "noop",
      candidates: [],
    });
    expect(result.kept.length).toBe(0);
    expect(result.report.experiments.length).toBe(0);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.report)).toBe(true);
  });

  it("keeps positive-metric variants by default", async () => {
    const candidates: ResearchCandidate[] = [
      { hypothesis: "v0", metrics: { fitness: 0.9 } },
      { hypothesis: "v1", metrics: { fitness: -0.1 } },
      { hypothesis: "v2", metrics: { fitness: 0.05 } },
    ];
    const result = await runResearchCandidate({
      objective: "obj",
      candidates,
    });
    const keptHypotheses = result.kept.map((e) => e.hypothesis);
    expect(keptHypotheses).toContain("v0");
    expect(keptHypotheses).toContain("v2");
    expect(keptHypotheses).not.toContain("v1");
  });

  it("honors a custom evaluate function", async () => {
    const candidates: ResearchCandidate[] = [
      { hypothesis: "a", metrics: { score: 100 } },
      { hypothesis: "b", metrics: { score: 1 } },
    ];
    const result = await runResearchCandidate({
      objective: "obj",
      candidates,
      evaluate: (m) => ((m["score"] ?? 0) >= 50 ? "keep" : "discard"),
    });
    const kept = result.kept.map((e) => e.hypothesis);
    expect(kept).toEqual(["a"]);
  });

  it("returns a frozen RDReport for downstream callers (QB#1)", async () => {
    const agent = new RDAgent({ maxExperiments: 1 });
    for await (const _e of agent.runLoop(
      "freeze-test",
      async () => "h",
      async () => ({ score: 1 }),
      () => "keep",
    )) {
      void _e;
    }
    const report = agent.getReport("freeze-test");
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.experiments)).toBe(true);
  });
});

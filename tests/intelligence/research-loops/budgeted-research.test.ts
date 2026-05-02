/**
 * budgeted-research tests — caps + intermediate-finding contract.
 */

import { describe, it, expect } from "vitest";
import {
  runBudgetedResearch,
  type ResearchRunner,
} from "../../../src/intelligence/research-loops/budgeted-research.js";

describe("runBudgetedResearch validation", () => {
  it("rejects empty query", async () => {
    await expect(
      runBudgetedResearch({ query: "", maxIterations: 1, maxWallClockMs: 1_000 }),
    ).rejects.toThrow(/non-empty/);
  });
  it("rejects non-positive maxIterations", async () => {
    await expect(
      runBudgetedResearch({ query: "x", maxIterations: 0, maxWallClockMs: 1_000 }),
    ).rejects.toThrow(/positive integer/);
  });
  it("rejects non-positive maxWallClockMs", async () => {
    await expect(
      runBudgetedResearch({ query: "x", maxIterations: 1, maxWallClockMs: 0 }),
    ).rejects.toThrow(/positive/);
  });
});

describe("runBudgetedResearch — runner missing", () => {
  it("returns ok=false with stop=no-runner", async () => {
    const r = await runBudgetedResearch({
      query: "what is x?",
      maxIterations: 3,
      maxWallClockMs: 1_000,
    });
    expect(r.ok).toBe(false);
    expect(r.stopReason).toBe("no-runner");
    expect(r.findings).toHaveLength(1);
    const first = r.findings[0];
    if (!first) throw new Error("expected one finding");
    expect(first.content).toMatch(/no-runner/);
  });
});

describe("runBudgetedResearch — happy path", () => {
  it("runs maxIterations and stops with reason='max-iterations'", async () => {
    const runner: ResearchRunner = async ({ iteration }) => ({
      content: `step ${iteration}`,
    });
    const r = await runBudgetedResearch({
      query: "x",
      maxIterations: 4,
      maxWallClockMs: 60_000,
      runner,
    });
    expect(r.ok).toBe(true);
    expect(r.stopReason).toBe("max-iterations");
    expect(r.findings.map((f) => f.content)).toEqual([
      "step 0",
      "step 1",
      "step 2",
      "step 3",
    ]);
  });
  it("step.done=true short-circuits with reason=completed", async () => {
    const runner: ResearchRunner = async ({ iteration }) => ({
      content: `step ${iteration}`,
      done: iteration === 1,
    });
    const r = await runBudgetedResearch({
      query: "x",
      maxIterations: 10,
      maxWallClockMs: 60_000,
      runner,
    });
    expect(r.stopReason).toBe("completed");
    expect(r.findings).toHaveLength(2);
  });
});

describe("runBudgetedResearch — caps fire", () => {
  it("wall-clock cap hits → reason=wall-clock-exhausted, partial findings retained", async () => {
    let fakeNow = 0;
    const advance = (ms: number) => {
      fakeNow += ms;
    };
    const runner: ResearchRunner = async ({ iteration }) => {
      advance(60); // each step takes 60ms in fake clock
      return { content: `iter ${iteration}` };
    };
    const r = await runBudgetedResearch({
      query: "x",
      maxIterations: 100,
      maxWallClockMs: 100, // exhausted on second iteration
      runner,
      now: () => fakeNow,
    });
    expect(r.stopReason).toBe("wall-clock-exhausted");
    expect(r.findings.length).toBeGreaterThanOrEqual(1);
    // Findings are retained even after cap fires — never empty hand.
    expect(r.findings[0]?.content).toBe("iter 0");
  });
  it("usd cap hits → reason=usd-exhausted", async () => {
    let usd = 0;
    const runner: ResearchRunner = async ({ iteration }) => {
      usd += 0.5;
      return { content: `iter ${iteration}` };
    };
    const r = await runBudgetedResearch({
      query: "x",
      maxIterations: 100,
      maxWallClockMs: 60_000,
      maxUsd: 1,
      runner,
      costReader: () => usd,
    });
    expect(r.stopReason).toBe("usd-exhausted");
    expect(r.findings.length).toBeGreaterThan(0);
  });
});

describe("runBudgetedResearch — error path", () => {
  it("runner throw → ok=false, stop=step-error, error finding included", async () => {
    const runner: ResearchRunner = async ({ iteration }) => {
      if (iteration === 1) throw new Error("boom");
      return { content: `iter ${iteration}` };
    };
    const r = await runBudgetedResearch({
      query: "x",
      maxIterations: 5,
      maxWallClockMs: 60_000,
      runner,
    });
    expect(r.ok).toBe(false);
    expect(r.stopReason).toBe("step-error");
    expect(r.findings).toHaveLength(2);
    const second = r.findings[1];
    if (!second) throw new Error("expected second");
    expect(second.content).toMatch(/step-error iter=1.*boom/);
  });
});

describe("runBudgetedResearch — priorFindings exposure", () => {
  it("each iteration sees all prior findings (immutable copy)", async () => {
    const seen: number[] = [];
    const runner: ResearchRunner = async ({ priorFindings, iteration }) => {
      seen.push(priorFindings.length);
      return { content: `iter ${iteration}` };
    };
    await runBudgetedResearch({
      query: "x",
      maxIterations: 3,
      maxWallClockMs: 60_000,
      runner,
    });
    expect(seen).toEqual([0, 1, 2]);
  });
});

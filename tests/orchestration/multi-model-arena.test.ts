import { describe, expect, it } from "vitest";
import {
  renderArenaMarkdown,
  runArena,
  type ContestantFn,
} from "../../src/orchestration/multi-model-arena.ts";

const REPEAT: (text: string) => ContestantFn = (text) => async () => text;
const SLOW: (text: string, ms: number) => ContestantFn = (text, ms) => async () => {
  await new Promise((r) => setTimeout(r, ms));
  return text;
};
const FAILING: ContestantFn = async () => {
  throw new Error("synthetic failure");
};

describe("runArena — basic dispatch", () => {
  it("collects results from all contestants in parallel", async () => {
    const r = await runArena({
      query: "test",
      contestants: [
        { id: "a", fn: REPEAT("alpha") },
        { id: "b", fn: REPEAT("beta") },
        { id: "c", fn: REPEAT("gamma") },
      ],
    });
    expect(r.contestants).toHaveLength(3);
    expect(r.contestants.every((c) => c.status === "ok")).toBe(true);
  });

  it("captures errors as error status with errorMessage", async () => {
    const r = await runArena({
      query: "x",
      contestants: [
        { id: "a", fn: REPEAT("works") },
        { id: "broken", fn: FAILING },
      ],
    });
    const broken = r.contestants.find((c) => c.id === "broken");
    expect(broken?.status).toBe("error");
    expect(broken?.errorMessage).toMatch(/synthetic failure/);
  });

  it("captures timeouts as timeout status", async () => {
    const r = await runArena({
      query: "x",
      contestants: [
        { id: "fast", fn: REPEAT("done") },
        { id: "slow", fn: SLOW("never", 1000) },
      ],
      timeoutMs: 50,
    });
    const slow = r.contestants.find((c) => c.id === "slow");
    expect(slow?.status).toBe("timeout");
  });

  it("reports per-contestant latency", async () => {
    const r = await runArena({
      query: "x",
      contestants: [{ id: "a", fn: SLOW("ok", 30) }],
    });
    expect(r.contestants[0]?.latencyMs).toBeGreaterThanOrEqual(20);
  });
});

describe("voting schemes", () => {
  it("longest picks the contestant with the longest response", async () => {
    const r = await runArena({
      query: "x",
      voting: "longest",
      contestants: [
        { id: "short", fn: REPEAT("ok") },
        { id: "longer", fn: REPEAT("a much much much longer answer with more text") },
        { id: "med", fn: REPEAT("medium answer") },
      ],
    });
    expect(r.winnerId).toBe("longer");
  });

  it("first-ok returns the first non-error contestant in input order", async () => {
    const r = await runArena({
      query: "x",
      voting: "first-ok",
      contestants: [
        { id: "broken", fn: FAILING },
        { id: "second", fn: REPEAT("hi") },
        { id: "third", fn: REPEAT("hello") },
      ],
    });
    expect(r.winnerId).toBe("second");
  });

  it("judge-scored requires a judge", async () => {
    await expect(
      runArena({
        query: "x",
        voting: "judge-scored",
        contestants: [{ id: "a", fn: REPEAT("ok") }],
      }),
    ).rejects.toThrow(/judge function/);
  });

  it("judge-scored picks the contestant with highest score", async () => {
    const r = await runArena({
      query: "x",
      voting: "judge-scored",
      contestants: [
        { id: "a", fn: REPEAT("answer A") },
        { id: "b", fn: REPEAT("answer B") },
        { id: "c", fn: REPEAT("answer C") },
      ],
      judge: async ({ responses }) =>
        responses.map((r) => ({ id: r.id, score: r.id === "b" ? 0.9 : 0.4 })),
    });
    expect(r.winnerId).toBe("b");
  });

  it("judge-scored clamps scores to [0,1]", async () => {
    const r = await runArena({
      query: "x",
      voting: "judge-scored",
      contestants: [{ id: "a", fn: REPEAT("ok") }],
      judge: async () => [{ id: "a", score: 999 }],
    });
    expect(r.contestants[0]?.judgeScore).toBe(1);
  });

  it("returns null winner when all contestants failed", async () => {
    const r = await runArena({
      query: "x",
      contestants: [{ id: "a", fn: FAILING }, { id: "b", fn: FAILING }],
    });
    expect(r.winnerId).toBeNull();
  });
});

describe("clusters + most-agreeing voting", () => {
  it("groups identical responses into one cluster", async () => {
    const r = await runArena({
      query: "x",
      contestants: [
        { id: "a", fn: REPEAT("paris is the capital of france") },
        { id: "b", fn: REPEAT("paris is the capital of france.") },
        { id: "outlier", fn: REPEAT("the moon is made of cheese") },
      ],
    });
    expect(r.clusters.length).toBe(2);
  });

  it("most-agreeing picks the contestant in the heaviest cluster", async () => {
    const r = await runArena({
      query: "x",
      voting: "most-agreeing",
      contestants: [
        { id: "claude", fn: REPEAT("paris is the capital of france"), weight: 1.0 },
        { id: "gpt", fn: REPEAT("paris is the capital of france"), weight: 1.0 },
        { id: "grok", fn: REPEAT("paris is the capital of france"), weight: 1.0 },
        { id: "outlier", fn: REPEAT("the moon is the capital"), weight: 5.0 },
      ],
    });
    // 3 in agreement (total weight 3.0) > 1 outlier (weight 5.0) — actually the outlier wins
    // because most-agreeing selects the heaviest CLUSTER. Verify that.
    const winner = r.contestants.find((c) => c.id === r.winnerId);
    expect(winner?.id).toBe("outlier");
  });

  it("most-agreeing on equal weight picks higher-individual-weight contestant", async () => {
    const r = await runArena({
      query: "x",
      voting: "most-agreeing",
      contestants: [
        { id: "low", fn: REPEAT("paris is the capital"), weight: 1 },
        { id: "high", fn: REPEAT("paris is the capital"), weight: 2 },
      ],
    });
    expect(r.winnerId).toBe("high");
  });

  it("computes cluster weights correctly", async () => {
    const r = await runArena({
      query: "x",
      contestants: [
        { id: "a", fn: REPEAT("the cat sat on the mat"), weight: 1 },
        { id: "b", fn: REPEAT("the cat sat on the mat"), weight: 2 },
      ],
    });
    expect(r.clusterWeights[0]).toBe(3);
  });
});

describe("renderArenaMarkdown", () => {
  it("emits a structured Markdown report", async () => {
    const r = await runArena({
      query: "summarize this",
      contestants: [
        { id: "a", label: "Alpha", fn: REPEAT("Alpha says: stuff") },
        { id: "b", label: "Beta", fn: REPEAT("Beta says: other stuff") },
      ],
    });
    const md = renderArenaMarkdown(r);
    expect(md).toContain("# Arena:");
    expect(md).toContain("Winner:");
    expect(md).toContain("| Contestant |");
    expect(md).toContain("Alpha");
    expect(md).toContain("Beta");
  });
});

describe("concurrency cap", () => {
  it("respects the concurrency cap", async () => {
    let active = 0;
    let max = 0;
    const tracked: ContestantFn = async () => {
      active += 1;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 30));
      active -= 1;
      return "ok";
    };
    await runArena({
      query: "x",
      concurrency: 2,
      contestants: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, fn: tracked })),
    });
    expect(max).toBeLessThanOrEqual(2);
    expect(max).toBeGreaterThanOrEqual(2);
  });
});

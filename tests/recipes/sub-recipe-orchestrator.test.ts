import { describe, expect, it } from "vitest";
import {
  computeBatches,
  orchestrateSubRecipes,
  renderSubRecipeReport,
  type RunRecipeFn,
  type SubRecipeRef,
} from "../../src/recipes/sub-recipe-orchestrator.ts";

const okRunner: RunRecipeFn = async (ref) => ({
  ok: true,
  outputs: { from: ref },
  durationMs: 5,
});

describe("computeBatches — topological scheduler", () => {
  it("returns single batch when no deps", () => {
    const r = computeBatches([
      { ref: "a", with: {} },
      { ref: "b", with: {} },
      { ref: "c", with: {} },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.batches).toEqual([["a", "b", "c"]]);
  });

  it("schedules linear chain a->b->c into 3 batches", () => {
    const r = computeBatches(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
        { ref: "c", with: {} },
      ],
      [
        ["a", "b"],
        ["b", "c"],
      ],
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.batches).toEqual([["a"], ["b"], ["c"]]);
  });

  it("groups independent nodes into the same batch", () => {
    const r = computeBatches(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
        { ref: "c", with: {} },
        { ref: "d", with: {} },
      ],
      [
        ["a", "c"],
        ["b", "d"],
      ],
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect([...(r.batches[0] ?? [])].sort()).toEqual(["a", "b"]);
      expect([...(r.batches[1] ?? [])].sort()).toEqual(["c", "d"]);
    }
  });

  it("detects cycles", () => {
    const r = computeBatches(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
      ],
      [
        ["a", "b"],
        ["b", "a"],
      ],
    );
    expect(r.ok).toBe(false);
  });

  it("ignores dangling edges to nonexistent refs", () => {
    const r = computeBatches([{ ref: "a", with: {} }], [["a", "ghost"]]);
    expect(r.ok).toBe(true);
  });

  it("handles empty input", () => {
    const r = computeBatches([]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.batches).toHaveLength(0);
  });
});

describe("orchestrateSubRecipes — happy paths", () => {
  it("runs all sub-recipes and reports ok status", async () => {
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
      ],
      okRunner,
    );
    expect(r.status).toBe("ok");
    expect(r.runs).toHaveLength(2);
    expect(r.runs.every((x) => x.status === "ok")).toBe(true);
  });

  it("merges outputs only when bindOutputsTo is declared", async () => {
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {}, bindOutputsTo: "alpha" },
        { ref: "b", with: {} },
      ],
      okRunner,
    );
    expect(r.mergedOutputs).toEqual({ alpha: { from: "a" } });
  });

  it("ISOLATES sub-recipes — runner only sees declared 'with' inputs", async () => {
    const seen: Record<string, unknown>[] = [];
    const isolatingRunner: RunRecipeFn = async (_, inputs) => {
      seen.push({ ...inputs });
      return { ok: true, outputs: {}, durationMs: 0 };
    };
    await orchestrateSubRecipes(
      [
        { ref: "a", with: { x: 1 } },
        { ref: "b", with: { y: 2 } },
      ],
      isolatingRunner,
    );
    expect(seen[0]).toEqual({ x: 1 });
    expect(seen[1]).toEqual({ y: 2 });
  });
});

describe("orchestrateSubRecipes — failure modes", () => {
  it("returns partial when one sub-recipe fails (default)", async () => {
    const mixed: RunRecipeFn = async (ref) =>
      ref === "b"
        ? { ok: false, error: "boom", durationMs: 1 }
        : { ok: true, outputs: { ref }, durationMs: 1 };
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
        { ref: "c", with: {} },
      ],
      mixed,
    );
    expect(r.status).toBe("partial");
    const failed = r.runs.find((x) => x.status === "failed");
    expect(failed?.ref).toBe("b");
  });

  it("aborts subsequent batches when stopOnError:true", async () => {
    const failer: RunRecipeFn = async () => ({
      ok: false,
      error: "boom",
      durationMs: 1,
    });
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
        { ref: "c", with: {} },
      ],
      failer,
      {
        dependencies: [
          ["a", "b"],
          ["b", "c"],
        ],
        stopOnError: true,
      },
    );
    expect(r.status).toBe("failed");
    expect(r.runs.find((x) => x.ref === "c")?.status).toBe("skipped");
  });

  it("returns failed when dependency cycle detected", async () => {
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {} },
        { ref: "b", with: {} },
      ],
      okRunner,
      {
        dependencies: [
          ["a", "b"],
          ["b", "a"],
        ],
      },
    );
    expect(r.status).toBe("failed");
  });
});

describe("orchestrateSubRecipes — concurrency", () => {
  it("respects maxConcurrency cap within a batch", async () => {
    let active = 0;
    let max = 0;
    const tracker: RunRecipeFn = async () => {
      active += 1;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      return { ok: true, outputs: {}, durationMs: 20 };
    };
    const subs: SubRecipeRef[] = [
      { ref: "a", with: {} },
      { ref: "b", with: {} },
      { ref: "c", with: {} },
      { ref: "d", with: {} },
    ];
    await orchestrateSubRecipes(subs, tracker, { maxConcurrency: 2 });
    expect(max).toBe(2);
  });
});

describe("renderSubRecipeReport", () => {
  it("emits a Markdown report listing batches + per-run outcomes", async () => {
    const r = await orchestrateSubRecipes(
      [
        { ref: "a", with: {}, bindOutputsTo: "alpha" },
        { ref: "b", with: {} },
      ],
      okRunner,
    );
    const md = renderSubRecipeReport(r);
    expect(md).toContain("# Sub-Recipe Orchestration");
    expect(md).toContain("## Batch 1");
    expect(md).toContain("a");
    expect(md).toContain("alpha");
  });

  it("includes merged outputs section when bindings present", async () => {
    const r = await orchestrateSubRecipes(
      [{ ref: "a", with: {}, bindOutputsTo: "alpha" }],
      okRunner,
    );
    const md = renderSubRecipeReport(r);
    expect(md).toContain("Merged outputs");
    expect(md).toContain("alpha");
  });
});

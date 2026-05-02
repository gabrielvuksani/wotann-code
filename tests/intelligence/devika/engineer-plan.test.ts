import { describe, it, expect } from "vitest";
import {
  generateEngineerPlan,
} from "../../../src/intelligence/devika/engineer-plan.js";

describe("Devika engineer-plan", () => {
  it("returns a fixture plan when no LLM supplied", async () => {
    const plan = await generateEngineerPlan("Build a CLI for X");
    expect(plan.goal).toBe("Build a CLI for X");
    expect(plan.phases.length).toBeGreaterThan(0);
    const kinds = plan.phases.map((p) => p.kind);
    expect(kinds).toContain("setup");
    expect(kinds).toContain("implement");
    expect(kinds).toContain("test");
    expect(kinds).toContain("review");
  });

  it("rejects empty goal", async () => {
    await expect(generateEngineerPlan("")).rejects.toThrow(/empty/);
    await expect(generateEngineerPlan("   ")).rejects.toThrow(/empty/);
  });

  it("phases have at least one task each", async () => {
    const plan = await generateEngineerPlan("g");
    for (const phase of plan.phases) {
      expect(phase.tasks.length).toBeGreaterThan(0);
      for (const t of phase.tasks) {
        expect(t.id.length).toBeGreaterThan(0);
        expect(t.acceptanceCriteria.length).toBeGreaterThan(0);
      }
    }
  });

  it("uses caller LLM and returns the parsed shape", async () => {
    const fakePlan = {
      goal: "g",
      phases: [
        {
          kind: "implement",
          title: "T",
          tasks: [{ id: "t1", description: "d", acceptanceCriteria: ["a"] }],
        },
      ],
      risks: [],
    };
    const plan = await generateEngineerPlan("g", {
      llm: () => JSON.stringify(fakePlan),
    });
    expect(plan.phases.length).toBe(1);
    expect(plan.phases[0]?.title).toBe("T");
  });

  it("falls back to fixture when LLM returns invalid JSON", async () => {
    const plan = await generateEngineerPlan("g", { llm: () => "not json" });
    expect(plan.risks.some((r) => r.includes("LLM JSON parse error"))).toBe(true);
    expect(plan.phases.length).toBeGreaterThan(0);
  });

  it("falls back when LLM returns wrong shape", async () => {
    const plan = await generateEngineerPlan("g", {
      llm: () => JSON.stringify({ unrelated: 1 }),
    });
    expect(plan.risks.some((r) => r.includes("did not match plan shape"))).toBe(true);
  });
});

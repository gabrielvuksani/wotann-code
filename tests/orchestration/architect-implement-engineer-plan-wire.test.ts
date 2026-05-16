/**
 * Round 64 wire test (zombie #16) — verifies that the Devika
 * EngineerPlan builder is reachable through architect-implement's
 * `planShape: "engineer-plan"` option.
 *
 * Before this wire, `src/intelligence/devika/engineer-plan.ts` had no
 * production importer outside its own test file. With the wire, every
 * caller of `runArchitectImplement({ planShape: "engineer-plan" })`
 * exercises the builder.
 */
import { describe, it, expect } from "vitest";

import {
  runArchitectImplement,
  type LlmCallable,
} from "../../src/orchestration/architect-implement.js";

describe("Round 64 — architect-implement engineer-plan wire", () => {
  it("default planShape is markdown — pre-existing behaviour is preserved", async () => {
    const result = await runArchitectImplement("build a calculator");
    expect(result.planShape).toBe("markdown");
    expect(result.engineerPlan).toBeUndefined();
    // Fixture-style markdown spec.
    expect(result.spec).toContain("Architect Spec");
  });

  it("planShape: 'engineer-plan' returns a structured plan", async () => {
    const result = await runArchitectImplement("ship a CLI", {
      planShape: "engineer-plan",
    });
    expect(result.planShape).toBe("engineer-plan");
    expect(result.engineerPlan).toBeDefined();
    expect(result.engineerPlan?.goal).toBe("ship a CLI");
    // The fixture plan has setup/implement/test/review phases.
    const kinds = result.engineerPlan?.phases.map((p) => p.kind) ?? [];
    expect(kinds).toContain("setup");
    expect(kinds).toContain("implement");
    expect(kinds).toContain("test");
    expect(kinds).toContain("review");
  });

  it("engineer-plan spec is JSON-parseable to the same plan object", async () => {
    const result = await runArchitectImplement("write docs", {
      planShape: "engineer-plan",
    });
    const parsed = JSON.parse(result.spec) as unknown;
    expect(parsed).toEqual(result.engineerPlan);
  });

  it("architect LLM is forwarded to the EngineerPlan builder", async () => {
    let captured = "";
    const architect: LlmCallable = async (prompt) => {
      captured = prompt;
      return JSON.stringify({
        goal: "test",
        phases: [
          {
            kind: "implement",
            title: "Custom",
            tasks: [{ id: "x", description: "y", acceptanceCriteria: ["z"] }],
          },
        ],
        risks: [],
      });
    };
    const result = await runArchitectImplement("test", {
      planShape: "engineer-plan",
      architectLlm: architect,
    });
    // The LLM's plan was used (single Custom phase, not the 4-phase fixture).
    expect(result.engineerPlan?.phases).toHaveLength(1);
    expect(result.engineerPlan?.phases[0]?.title).toBe("Custom");
    // The architect's prompt mentions EngineerPlan in the JSON-shape directive.
    expect(captured).toContain("EngineerPlan");
  });

  it("implementer receives the engineer-plan JSON in its prompt", async () => {
    let implPrompt = "";
    const impl: LlmCallable = async (prompt) => {
      implPrompt = prompt;
      return "code";
    };
    const result = await runArchitectImplement("X", {
      planShape: "engineer-plan",
      implementerLlm: impl,
    });
    expect(implPrompt).toContain("phases");
    expect(implPrompt).toContain("acceptanceCriteria");
    expect(result.implementation).toBe("code");
  });

  it("result is frozen and planShape is included for both shapes", async () => {
    const md = await runArchitectImplement("t");
    expect(Object.isFrozen(md)).toBe(true);
    expect(md.planShape).toBe("markdown");

    const ep = await runArchitectImplement("t", { planShape: "engineer-plan" });
    expect(Object.isFrozen(ep)).toBe(true);
    expect(ep.planShape).toBe("engineer-plan");
  });
});

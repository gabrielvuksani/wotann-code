/**
 * Crew tests — role registry, assembly, sequential execution.
 */

import { describe, it, expect } from "vitest";
import {
  assembleCrew,
  getRole,
  listRoles,
  type CrewExecutor,
} from "../../src/orchestration/crew.js";

describe("crew role registry", () => {
  it("lists all 4 roles", () => {
    const roles = listRoles();
    const ids = roles.map((r) => r.id).sort();
    expect(ids).toEqual(["Engineer", "PM", "Researcher", "Reviewer"]);
  });

  it("getRole returns null for unknown id", () => {
    // @ts-expect-error — fuzz unknown id
    expect(getRole("Wizard")).toBe(null);
  });

  it("each role has a non-empty system prompt and tool affinity", () => {
    for (const role of listRoles()) {
      expect(role.systemPromptTemplate.length).toBeGreaterThan(20);
      expect(role.toolAffinity.length).toBeGreaterThan(0);
    }
  });
});

describe("crew.assembleCrew + execute", () => {
  it("rejects empty role list", () => {
    expect(() => assembleCrew([])).toThrow(/at least one role/);
  });

  it("rejects unknown role id", () => {
    // @ts-expect-error — fuzz
    expect(() => assembleCrew(["Cleric"])).toThrow(/unknown role/);
  });

  it("executes roles sequentially with the deterministic fixture", async () => {
    const crew = assembleCrew(["Researcher", "Engineer", "Reviewer"]);
    const result = await crew.execute("Refactor the auth module");
    expect(result.ok).toBe(true);
    expect(result.task).toBe("Refactor the auth module");
    expect(result.steps.map((s) => s.roleId)).toEqual(["Researcher", "Engineer", "Reviewer"]);
    expect(result.steps.every((s) => s.ok)).toBe(true);
  });

  it("passes prior outputs to later roles", async () => {
    const seenPriors: number[] = [];
    const executor: CrewExecutor = async (input) => {
      seenPriors.push(input.priorOutputs.length);
      return { ok: true, output: `${input.role.id}-out` };
    };
    const crew = assembleCrew(["PM", "Engineer", "Reviewer"], { executor });
    const result = await crew.execute("ship feature");
    expect(result.ok).toBe(true);
    // PM sees 0 priors, Engineer sees 1, Reviewer sees 2
    expect(seenPriors).toEqual([0, 1, 2]);
  });

  it("stops at first failed role and returns ok=false", async () => {
    const executor: CrewExecutor = async (input) => {
      if (input.role.id === "Engineer") {
        return { ok: false, output: "", error: "build broken" };
      }
      return { ok: true, output: "ok" };
    };
    const crew = assembleCrew(["Researcher", "Engineer", "Reviewer"], { executor });
    const result = await crew.execute("ship feature");
    expect(result.ok).toBe(false);
    // Stopped after Engineer — Reviewer never ran.
    expect(result.steps).toHaveLength(2);
    const eng = result.steps[1];
    if (!eng) throw new Error("expected engineer step");
    expect(eng.error).toBe("build broken");
  });

  it("rejects empty task at execute", async () => {
    const crew = assembleCrew(["Engineer"]);
    await expect(crew.execute("")).rejects.toThrow(/task must be a non-empty string/);
  });

  it("survives executor throwing — converts to ok=false", async () => {
    const executor: CrewExecutor = async () => {
      throw new Error("LLM timed out");
    };
    const crew = assembleCrew(["Engineer"], { executor });
    const result = await crew.execute("any task");
    expect(result.ok).toBe(false);
    const step = result.steps[0];
    if (!step) throw new Error("expected step");
    expect(step.error).toContain("LLM timed out");
  });

  it("frozen roles array on the crew", () => {
    const crew = assembleCrew(["Engineer"]);
    expect(Object.isFrozen(crew.roles)).toBe(true);
  });
});

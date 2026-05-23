import { describe, expect, it } from "vitest";
import { planSpecialistLanes } from "../../src/orchestration/specialist-lanes.js";

describe("specialist lanes", () => {
  it("assigns scarce parallel slots by priority to matching named identities", () => {
    const plan = planSpecialistLanes({
      maxConcurrent: 2,
      requests: [
        { id: "build", kind: "build", prompt: "implement", priority: 1 },
        { id: "review", kind: "review", prompt: "audit", priority: 10 },
        { id: "research", kind: "research", prompt: "find evidence", priority: 5 },
      ],
    });

    expect(plan.assignments.map((assignment) => assignment.requestId)).toEqual(["review", "research"]);
    expect(plan.assignments[0]?.agent.systemPrompt).toContain("reviewer");
    expect(plan.assignments[1]?.agent.systemPrompt).toContain("researcher");
    expect(plan.queued.map((request) => request.id)).toEqual(["build"]);
  });

  it("rejects invalid concurrency budgets", () => {
    expect(() => planSpecialistLanes({ maxConcurrent: 0, requests: [] })).toThrow(
      "maxConcurrent must be a positive integer",
    );
  });
});

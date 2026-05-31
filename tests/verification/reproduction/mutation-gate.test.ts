import { describe, it, expect } from "vitest";
import {
  gateMutation,
  runMutationGate,
  type MutationRunner,
} from "../../../src/verification/reproduction/mutation-gate.js";

describe("gateMutation", () => {
  it("flags weak-tests when no mutants are generated (tests don't exercise the change)", () => {
    const r = gateMutation({ killed: 0, total: 0 });
    expect(r.weakTests).toBe(true);
    expect(r.reason).toMatch(/no mutants/i);
  });

  it("flags weak-tests when the mutation score is below threshold", () => {
    const r = gateMutation({ killed: 2, total: 10 }); // 0.2 < 0.6
    expect(r.weakTests).toBe(true);
    expect(r.score).toBeCloseTo(0.2);
  });

  it("passes when the mutation score meets the threshold", () => {
    const r = gateMutation({ killed: 7, total: 10 }); // 0.7 >= 0.6
    expect(r.weakTests).toBe(false);
  });
});

describe("runMutationGate", () => {
  const okRunner = (killed: number, total: number): MutationRunner => ({
    probe: async () => ({ ok: true }),
    run: async () => ({ killed, total }),
  });

  it("does NOT flag weak-tests when the mutation tool is unavailable (bonus check, not a blocker)", async () => {
    const runner: MutationRunner = {
      probe: async () => ({ ok: false, reason: "stryker" }),
      run: async () => ({ killed: 0, total: 0 }),
    };
    const r = await runMutationGate("/tmp/x", ["src/a.ts"], runner);
    expect(r.unavailable).toMatch(/unavailable/);
    expect(r.weakTests).toBe(false);
  });

  it("flags weak-tests when a real run scores below threshold", async () => {
    const r = await runMutationGate("/tmp/x", ["src/a.ts"], okRunner(1, 10));
    expect(r.weakTests).toBe(true);
  });
});

import { describe, it, expect } from "vitest";
import { decideReproductionVerdict } from "../../../src/verification/reproduction/verdict.js";

const claimedAllPass = { testsPass: true, typecheckPass: true, lintPass: true };

describe("decideReproductionVerdict", () => {
  it("returns 'tamper' (highest precedence) when the diff touched the grading surface", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: false, typecheckPass: false, lintPass: false },
      tampered: true,
    });
    expect(r.verdict).toBe("tamper");
  });

  it("returns 'infra-error' (never auto-pass) when the replay could not run", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: null, typecheckPass: null, lintPass: null },
      tampered: false,
      infraError: "replay:unavailable:docker",
    });
    expect(r.verdict).toBe("infra-error");
    expect(r.infraError).toBe("replay:unavailable:docker");
  });

  it("returns 'contradicted' when the agent claimed pass but the harness observed fail", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: false, typecheckPass: true, lintPass: true },
      tampered: false,
    });
    expect(r.verdict).toBe("contradicted");
    expect(r.contradictions.join(" ")).toMatch(/tests/i);
  });

  it("returns 'reproduced' when claimed pass == observed pass and the diff is clean", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: true, lintPass: true },
      tampered: false,
    });
    expect(r.verdict).toBe("reproduced");
    expect(r.contradictions).toEqual([]);
  });

  it("does NOT contradict a claim for a check that was not run (observed null)", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: null, lintPass: null },
      tampered: false,
    });
    expect(r.verdict).toBe("reproduced");
  });

  it("returns 'weak-tests' when the Phase-B mutation gate flags it (and nothing higher fires)", () => {
    const r = decideReproductionVerdict({
      claimed: claimedAllPass,
      observed: { testsPass: true, typecheckPass: true, lintPass: true },
      tampered: false,
      weakTests: true,
    });
    expect(r.verdict).toBe("weak-tests");
  });
});

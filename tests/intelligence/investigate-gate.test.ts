import { describe, it, expect } from "vitest";

import {
  investigateGate,
  investigateGateOrThrow,
  InvestigationRequiredError,
} from "../../src/intelligence/investigate-gate.js";

describe("investigateGate", () => {
  it("throws InvestigationRequiredError when no hypotheses are given", () => {
    expect(() =>
      investigateGate({
        problem: "tests fail intermittently on CI",
        hypotheses: [],
        evidence: ["last 5 runs failed", "passes locally"],
      }),
    ).toThrow(InvestigationRequiredError);
  });

  it("returns ok:false when problem is empty", () => {
    const result = investigateGate({
      problem: "   ",
      hypotheses: ["something is wrong with the cache layer"],
      evidence: ["cache evicts at random"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/problem statement/i);
  });

  it("returns ok:false when hypotheses are too short", () => {
    const result = investigateGate({
      problem: "tests fail",
      hypotheses: ["race"],
      evidence: ["log shows interleaved writes"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/too short/);
  });

  it("returns ok:false when evidence count < hypotheses count", () => {
    const result = investigateGate({
      problem: "tests fail intermittently on CI",
      hypotheses: [
        "race condition between worker threads",
        "stale cache entry leaking between tests",
      ],
      evidence: ["only one piece of evidence here"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/at least 2/);
  });

  it("returns ok:false when evidence items are too short", () => {
    const result = investigateGate({
      problem: "p",
      hypotheses: ["a sufficiently specific hypothesis about caching"],
      evidence: ["short"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/too short/);
  });

  it("returns ok:true when investigation meets the bar", () => {
    const result = investigateGate({
      problem: "screenshot diff regressed by 12% on main",
      hypotheses: [
        "font fallback changed after package update",
        "new CSS rule shifted the hero element",
      ],
      evidence: [
        "system font fallback differs on the new base image",
        "git log shows hero.css edit in last 3 commits",
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.summary).toMatch(/Investigated/);
  });

  it("honors a custom min-evidence-per-hypothesis", () => {
    const input = {
      problem: "p",
      hypotheses: ["a sufficiently specific hypothesis xyz"],
      evidence: ["evidence one", "evidence two"],
    } as const;
    const r1 = investigateGate(input, { minEvidencePerHypothesis: 2 });
    expect(r1.ok).toBe(true);

    const r2 = investigateGate(input, { minEvidencePerHypothesis: 3 });
    expect(r2.ok).toBe(false);
  });
});

describe("investigateGateOrThrow", () => {
  it("returns summary when investigation passes", () => {
    const summary = investigateGateOrThrow({
      problem: "x",
      hypotheses: ["a sufficiently specific hypothesis about caching"],
      evidence: ["a concrete piece of evidence one"],
    });
    expect(summary).toMatch(/Investigated/);
  });

  it("throws InvestigationRequiredError on soft-fail", () => {
    expect(() =>
      investigateGateOrThrow({
        problem: "x",
        hypotheses: ["short"],
        evidence: ["evidence ok"],
      }),
    ).toThrow(InvestigationRequiredError);
  });
});

describe("investigate-gate — wired into verification-cascade", () => {
  it("exposes investigateGate from verification-cascade module", async () => {
    const mod = await import("../../src/intelligence/verification-cascade.js");
    expect(typeof mod.investigateGate).toBe("function");
  });
});

/**
 * Tests for iterativeRevise — the small-model amplifier loop.
 *
 * Coverage:
 *   - Initial scoring + best-so-far tracking
 *   - maxRevisions cap → stopReason: "max-revisions"
 *   - Early-stop threshold honoured even on initial
 *   - patience: N consecutive no-improvements halts the loop
 *   - revise() throw → stopReason: "revise-error", returns best so far
 *   - scorer() throw → attempt records the error, loop continues
 *   - 0 max revisions returns the initial response unchanged
 *   - Immutability — every attempt + the final result is frozen
 */

import { describe, it, expect } from "vitest";
import {
  iterativeRevise,
  type IterativeRevisionInput,
} from "../../src/intelligence/iterative-revision.js";

/**
 * Deterministic clock that increments by 10ms per `now()` call.
 * Lets us assert durationMs without coupling tests to wall-clock.
 */
function fakeClock(): () => number {
  let t = 1000;
  return () => {
    const out = t;
    t += 10;
    return out;
  };
}

describe("iterativeRevise — happy path", () => {
  it("returns the initial when maxRevisions=0", async () => {
    const result = await iterativeRevise({
      initialResponse: "init",
      task: "t",
      scorer: async () => 3,
      revise: async () => "should not be called",
      maxRevisions: 0,
      now: fakeClock(),
    });
    expect(result.finalResponse).toBe("init");
    expect(result.stopReason).toBe("no-revisions");
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]!.score).toBe(3);
  });

  it("revises up to the cap and stops at max-revisions when no early-stop hit", async () => {
    const scores = [1, 2, 3, 4]; // initial then 3 revisions, monotonic up
    let callIdx = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => scores[callIdx++]!,
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 3,
      now: fakeClock(),
    });
    expect(result.attempts).toHaveLength(4);
    expect(result.finalResponse).toBe("v3");
    expect(result.finalScore).toBe(4);
    expect(result.stopReason).toBe("max-revisions");
  });

  it("hits early-stop when initial already passes the threshold", async () => {
    let reviseCalled = false;
    const result = await iterativeRevise({
      initialResponse: "good-enough",
      task: "t",
      scorer: async () => 0.95,
      revise: async () => {
        reviseCalled = true;
        return "no";
      },
      maxRevisions: 5,
      earlyStopScore: 0.9,
      now: fakeClock(),
    });
    expect(reviseCalled).toBe(false);
    expect(result.stopReason).toBe("early-stop");
    expect(result.attempts).toHaveLength(1);
  });

  it("hits early-stop mid-loop when a revision crosses the threshold", async () => {
    // Scores: 0.5 (init), 0.7 (rev1), 0.95 (rev2 — crosses 0.9).
    const scores = [0.5, 0.7, 0.95, 1.0];
    let i = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => scores[i++]!,
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 5,
      earlyStopScore: 0.9,
      now: fakeClock(),
    });
    expect(result.stopReason).toBe("early-stop");
    expect(result.finalResponse).toBe("v2");
    expect(result.attempts).toHaveLength(3);
  });
});

describe("iterativeRevise — patience / no-improvement", () => {
  it("stops after N consecutive no-improvement revisions", async () => {
    // Initial 5 (best); rev1: 5 (no improvement); rev2: 5 (no improvement).
    // patience=2 → stop after rev2, total 3 attempts.
    const scores = [5, 5, 5, 5];
    let i = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => scores[i++]!,
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 10,
      patience: 2,
      now: fakeClock(),
    });
    expect(result.stopReason).toBe("no-improvement");
    expect(result.attempts).toHaveLength(3);
    expect(result.finalResponse).toBe("v0"); // best stayed initial
  });

  it("resets the no-improvement counter when a revision DOES improve", async () => {
    // 5, 5, 7 (resets), 7, 7, → patience=2 hits at index 4
    const scores = [5, 5, 7, 7, 7];
    let i = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => scores[i++]!,
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 10,
      patience: 2,
      now: fakeClock(),
    });
    expect(result.stopReason).toBe("no-improvement");
    expect(result.attempts).toHaveLength(5);
    expect(result.finalScore).toBe(7);
    expect(result.finalResponse).toBe("v2");
  });
});

describe("iterativeRevise — failure paths", () => {
  it("revise throw → stopReason: revise-error, returns best so far", async () => {
    let calls = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => calls + 1,
      revise: async () => {
        calls++;
        if (calls === 2) throw new Error("bang");
        return `v${calls}`;
      },
      maxRevisions: 5,
      now: fakeClock(),
    });
    expect(result.stopReason).toBe("revise-error");
    // Got initial + 1 successful revision before the throw on attempt 2
    expect(result.attempts.length).toBeGreaterThanOrEqual(2);
  });

  it("scorer throw on initial → attempt records error, revisions still run", async () => {
    let scoreCalls = 0;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => {
        scoreCalls++;
        if (scoreCalls === 1) throw new Error("scorer down");
        return scoreCalls;
      },
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 2,
      now: fakeClock(),
    });
    expect(result.attempts[0]!.scorerError).toMatch(/scorer down/);
    expect(result.attempts.length).toBe(3);
    expect(result.stopReason).toBe("max-revisions");
  });

  it("scorer returning non-finite → attempt records error", async () => {
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => Number.NaN,
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 1,
      patience: 5,
      now: fakeClock(),
    });
    expect(result.attempts[0]!.scorerError).toMatch(/non-finite/);
  });
});

describe("iterativeRevise — immutability", () => {
  it("result + attempts are frozen", async () => {
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => 1,
      revise: async () => "v1",
      maxRevisions: 1,
      now: fakeClock(),
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.attempts)).toBe(true);
  });

  it("attempts ordered oldest→newest with monotonic index 0..N", async () => {
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer: async () => Math.random(),
      revise: async ({ attempt }) => `v${attempt}`,
      maxRevisions: 4,
      patience: 99,
      now: fakeClock(),
    });
    const indices = result.attempts.map((a) => a.index);
    expect(indices).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("iterativeRevise — provider-agnostic contract", () => {
  it("works with a sync scorer wrapped in async (vendor adapter shim shape)", async () => {
    const scorer = async (r: string): Promise<number> => r.length / 100;
    const result = await iterativeRevise({
      initialResponse: "x",
      task: "make it longer",
      scorer,
      revise: async ({ currentBest }) => currentBest + "x".repeat(50),
      maxRevisions: 3,
      patience: 99,
      now: fakeClock(),
    });
    expect(result.finalScore).toBeGreaterThan(0.01);
  });

  it("accepts a closure-captured scorer (test-pass-count signal shape)", async () => {
    // Simulates: scorer = run test suite, return pass_count / total
    const fixedPassRates = [0.4, 0.6, 0.8, 0.9];
    let i = 0;
    const result = await iterativeRevise({
      initialResponse: "patch0",
      task: "fix the bug",
      scorer: async () => fixedPassRates[i++]!,
      revise: async ({ attempt }) => `patch${attempt}`,
      maxRevisions: 3,
      earlyStopScore: 0.85,
      now: fakeClock(),
    });
    expect(result.stopReason).toBe("early-stop");
    expect(result.finalResponse).toBe("patch3");
  });
});

// Type compile-check — make sure the IterativeRevisionInput contract
// stays callable from a vendor-agnostic site.
describe("type contract", () => {
  it("compiles a minimal input without provider-specific imports", () => {
    const input: IterativeRevisionInput = {
      initialResponse: "x",
      task: "y",
      scorer: async () => 1,
      revise: async () => "z",
    };
    expect(input).toBeDefined();
  });
});

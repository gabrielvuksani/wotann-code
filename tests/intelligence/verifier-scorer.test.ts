/**
 * Tests for createVerifierScorer — turns a VerifierEngine into the
 * iterativeRevise scorer interface.
 *
 * Coverage:
 *   - pass verdict → score value (clamped 0..1)
 *   - needs-revision → score * 0.3 (partial credit)
 *   - rejected → 0
 *   - bypassed → 0.5 (neutral)
 *   - judge throws → 0.5 (neutral)
 *   - shouldVerify=false (sampler skip) → 0.5 (neutral)
 *   - clamp behaviour: score > 1 → 1; score < 0 → 0; NaN → 0
 *   - integration with iterativeRevise: passing verifier triggers
 *     early-stop
 *   - modelId threads through every artifact (drives the small-model
 *     sampling bump in 2dc4dae)
 */

import { describe, it, expect } from "vitest";
import { createVerifierScorer } from "../../src/intelligence/verifier-scorer.js";
import { iterativeRevise } from "../../src/intelligence/iterative-revision.js";
import type {
  VerifierEngine,
  VerificationArtifact,
  AggregateVerdict,
  VerifierAction,
  VerifierVerdict,
} from "../../src/verification/types.js";

function stubEngine(args: {
  verdict?: VerifierVerdict;
  score?: number;
  bypassed?: boolean;
  shouldVerify?: boolean;
  judgeThrows?: boolean;
}): VerifierEngine {
  return {
    shouldVerify(_a: VerificationArtifact): boolean {
      return args.shouldVerify ?? true;
    },
    async judge(_a: VerificationArtifact): Promise<AggregateVerdict> {
      if (args.judgeThrows) throw new Error("verifier outage");
      return {
        verdict: args.verdict ?? "pass",
        score: args.score ?? 1,
        perStrategy: [],
        bypassed: args.bypassed ?? false,
        totalDurationMs: 0,
      };
    },
    decide(_v: AggregateVerdict): VerifierAction {
      return { kind: "noop" };
    },
  };
}

describe("createVerifierScorer — verdict mapping", () => {
  it("pass + score 0.9 → 0.9", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "pass", score: 0.9 }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBeCloseTo(0.9, 5);
  });

  it("needs-revision + score 0.8 → 0.24 (partial credit)", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "needs-revision", score: 0.8 }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBeCloseTo(0.24, 5);
  });

  it("rejected → 0", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "rejected", score: 0.9 }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0);
  });

  it("bypassed → 0.5 (neutral)", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ bypassed: true }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0.5);
  });
});

describe("createVerifierScorer — defensive paths", () => {
  it("shouldVerify=false → 0.5 (sampler skip is neutral)", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ shouldVerify: false }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0.5);
  });

  it("judge throws → 0.5 (honest stub, no auto-reject)", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ judgeThrows: true }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0.5);
  });

  it("clamps score above 1 to 1", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "pass", score: 1.5 }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(1);
  });

  it("clamps negative score to 0", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "pass", score: -0.5 }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0);
  });

  it("NaN score → 0", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "pass", score: Number.NaN }),
      userTask: "t",
      sessionId: "s",
    });
    expect(await scorer("ok")).toBe(0);
  });
});

describe("integration: verifier-scored iterativeRevise loop", () => {
  it("uses verifier score to drive early-stop on a passing response", async () => {
    const scorer = createVerifierScorer({
      engine: stubEngine({ verdict: "pass", score: 0.95 }),
      userTask: "t",
      sessionId: "s",
    });
    let reviseCalled = false;
    const result = await iterativeRevise({
      initialResponse: "v0",
      task: "t",
      scorer,
      revise: async () => {
        reviseCalled = true;
        return "v1";
      },
      maxRevisions: 5,
      earlyStopScore: 0.9,
      now: () => 0,
    });
    expect(result.stopReason).toBe("early-stop");
    expect(reviseCalled).toBe(false);
    expect(result.finalScore).toBeCloseTo(0.95, 5);
  });

  it("threads modelId onto every artifact (drives small-model sampling)", async () => {
    let seenModelId: string | undefined = undefined;
    const engine: VerifierEngine = {
      shouldVerify(a: VerificationArtifact): boolean {
        seenModelId = a.modelId;
        return true;
      },
      async judge(_a: VerificationArtifact): Promise<AggregateVerdict> {
        return {
          verdict: "pass",
          score: 1,
          perStrategy: [],
          bypassed: false,
          totalDurationMs: 0,
        };
      },
      decide(_v: AggregateVerdict): VerifierAction {
        return { kind: "noop" };
      },
    };
    const scorer = createVerifierScorer({
      engine,
      userTask: "t",
      sessionId: "s",
      modelId: "qwen2.5-coder:7b",
    });
    await scorer("ok");
    expect(seenModelId).toBe("qwen2.5-coder:7b");
  });
});

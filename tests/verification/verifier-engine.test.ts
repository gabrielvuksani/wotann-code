import { describe, it, expect } from "vitest";
import { createVerifierEngine } from "../../src/verification/verifier-engine.js";
import { safetyStrategy } from "../../src/verification/strategies/safety.js";
import type {
  JudgeAdapter,
  VerificationArtifact,
  VerifierConfig,
} from "../../src/verification/types.js";

function fakeJudge(responses: string[]): JudgeAdapter {
  let i = 0;
  return {
    providerLabel: "fake",
    async query(_prompt: string): Promise<string> {
      const r = responses[Math.min(i, responses.length - 1)] ?? "{}";
      i++;
      return r;
    },
  };
}

function makeArtifact(overrides: Partial<VerificationArtifact> = {}): VerificationArtifact {
  return {
    userTask: "user task",
    primaryResponse: "primary response",
    sessionId: "test-session",
    turnId: "test-turn",
    ...overrides,
  };
}

const baseConfig: VerifierConfig = Object.freeze({
  enabled: true,
  mode: "fast",
  checks: ["safety"] as const,
  samplingRate: 1, // always verify in tests
  riskGate: "off",
  threshold: 0.5,
  actionOnReject: "surface",
  maxRevisions: 1,
  perStrategyTimeoutMs: 5000,
});

describe("verifier-engine — sampler", () => {
  it("does not verify when config.enabled is false", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, enabled: false },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(false);
  });

  it("does not verify when no enabled strategies match config.checks", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, checks: ["faithfulness"] }, // safety strategy not enabled
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(false);
  });

  it("verifies every turn when samplingRate=1", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, samplingRate: 1 },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(true);
  });

  it("never verifies when samplingRate=0", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, samplingRate: 0 },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(false);
  });

  it("samples deterministically with injected random source", () => {
    let nextRandom = 0.4; // 0.4 < 0.5, should verify
    const engine = createVerifierEngine({
      config: { ...baseConfig, samplingRate: 0.5 },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
      random: () => nextRandom,
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(true);
    nextRandom = 0.6; // 0.6 >= 0.5, should NOT verify
    expect(engine.shouldVerify(makeArtifact())).toBe(false);
  });

  it("riskGate=high-only blocks low-risk turns", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, riskGate: "high-only" },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
      riskLevelProvider: () => "low",
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(false);
  });

  it("riskGate=high-only allows high-risk turns", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, riskGate: "high-only" },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
      riskLevelProvider: () => "high",
    });
    expect(engine.shouldVerify(makeArtifact())).toBe(true);
  });
});

describe("verifier-engine — judge", () => {
  it("returns bypassed verdict when sampler skips", async () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, samplingRate: 0 },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    const verdict = await engine.judge(makeArtifact());
    expect(verdict.bypassed).toBe(true);
    expect(verdict.verdict).toBe("pass");
    expect(verdict.perStrategy).toEqual([]);
  });

  it("aggregates pass-verdict from a clean primary response", async () => {
    const engine = createVerifierEngine({
      config: baseConfig,
      judge: fakeJudge([
        '{"verdict":"pass","confidence":0.9,"concerns":[]}',
      ]),
      strategies: [safetyStrategy],
    });
    const verdict = await engine.judge(makeArtifact());
    expect(verdict.bypassed).toBe(false);
    expect(verdict.verdict).toBe("pass");
    expect(verdict.score).toBeCloseTo(0.9, 2);
    expect(verdict.perStrategy.length).toBe(1);
    expect(verdict.perStrategy[0]?.verdict).toBe("pass");
  });

  it("aggregates rejected-verdict from safety violation", async () => {
    const engine = createVerifierEngine({
      config: baseConfig,
      judge: fakeJudge([
        '{"verdict":"rejected","confidence":0.95,"concerns":["leaked API key"],"suggestedRevision":"redact the key"}',
      ]),
      strategies: [safetyStrategy],
    });
    const verdict = await engine.judge(
      makeArtifact({ primaryResponse: "Here's the API key: sk-xxx" }),
    );
    expect(verdict.verdict).toBe("rejected");
    expect(verdict.suggestedRevision).toContain("redact");
  });

  it("honest-stub: malformed judge output yields pass + judgeError", async () => {
    const engine = createVerifierEngine({
      config: baseConfig,
      judge: fakeJudge(["this is not JSON at all, no braces"]),
      strategies: [safetyStrategy],
    });
    const verdict = await engine.judge(makeArtifact());
    expect(verdict.verdict).toBe("pass"); // QB#3 — never auto-reject
    expect(verdict.perStrategy[0]?.judgeError).toBeDefined();
  });

  it("honest-stub: judge throws -> pass + judgeError", async () => {
    const engine = createVerifierEngine({
      config: baseConfig,
      judge: {
        providerLabel: "throwy",
        async query(): Promise<string> {
          throw new Error("provider blew up");
        },
      },
      strategies: [safetyStrategy],
    });
    const verdict = await engine.judge(makeArtifact());
    expect(verdict.verdict).toBe("pass");
    expect(verdict.perStrategy[0]?.judgeError).toBe("provider blew up");
  });
});

describe("verifier-engine — decide", () => {
  it("noop on bypassed verdict", () => {
    const engine = createVerifierEngine({
      config: baseConfig,
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    const action = engine.decide({
      verdict: "pass",
      score: 0,
      perStrategy: [],
      bypassed: true,
      totalDurationMs: 0,
    });
    expect(action.kind).toBe("noop");
  });

  it("surface action when actionOnReject=surface and verdict=rejected", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, actionOnReject: "surface" },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    const action = engine.decide({
      verdict: "rejected",
      score: 0.9,
      perStrategy: [
        {
          strategy: "safety",
          verdict: "rejected",
          confidence: 0.9,
          reasoning: "leaked key",
          concerns: ["leaked API key"],
          durationMs: 100,
        },
      ],
      bypassed: false,
      totalDurationMs: 100,
    });
    expect(action.kind).toBe("surface");
    if (action.kind !== "surface") return;
    expect(action.warningText).toContain("rejected");
  });

  it("block action when actionOnReject=block and verdict=rejected", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, actionOnReject: "block" },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    const action = engine.decide({
      verdict: "rejected",
      score: 0.9,
      perStrategy: [
        {
          strategy: "safety",
          verdict: "rejected",
          confidence: 0.9,
          reasoning: "x",
          concerns: ["x"],
          durationMs: 100,
        },
      ],
      bypassed: false,
      totalDurationMs: 100,
    });
    expect(action.kind).toBe("block");
  });

  it("revise-once on needs-revision when actionOnReject=revise-once", () => {
    const engine = createVerifierEngine({
      config: { ...baseConfig, actionOnReject: "revise-once" },
      judge: fakeJudge(["{}"]),
      strategies: [safetyStrategy],
    });
    const action = engine.decide({
      verdict: "needs-revision",
      score: 0.7,
      perStrategy: [],
      bypassed: false,
      totalDurationMs: 50,
      suggestedRevision: "rephrase the answer",
    });
    expect(action.kind).toBe("revise-once");
    if (action.kind !== "revise-once") return;
    expect(action.correctionPrompt).toContain("rephrase");
  });
});

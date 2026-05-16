/**
 * Tests for the small-model verifier-sampling bump.
 *
 * Truth table for the new behaviour added by verifier-engine.ts:
 *   config rate | modelId             | profile rate | effective rate
 *   ──────────────────────────────────────────────────────────────────
 *   0.3         | (undefined)         | n/a          | 0.3 (no bump)
 *   0.3         | "gemma-2b"          | 1.0 (tiny)   | 1.0 (bumped)
 *   0.3         | "qwen2.5-coder:7b"  | 0.75 (small) | 0.75 (bumped)
 *   0.3         | "yi-9b-chat"        | 0.5 (medium) | 0.5 (bumped)
 *   0.3         | "claude-opus-4-7"   | 0.3 (large)  | 0.3 (no change)
 *   1.0         | "claude-opus-4-7"   | 0.3 (large)  | 1.0 (user wins)
 *   0.0         | "gemma-2b"          | 1.0 (tiny)   | 1.0 (bumped from 0)
 *
 * shouldVerify() takes max(configRate, profileRate). Small models get
 * more coverage automatically; the user's explicit higher rate is
 * never downgraded.
 */

import { describe, it, expect } from "vitest";
import { createVerifierEngine } from "../../src/verification/verifier-engine.js";
import type {
  VerifierConfig,
  VerifierStrategy,
  JudgeAdapter,
  VerificationArtifact,
  StrategyVerdict,
} from "../../src/verification/types.js";

function makeConfig(samplingRate: number): VerifierConfig {
  return {
    enabled: true,
    mode: "fast",
    samplingRate,
    checks: ["safety"],
    riskGate: "off",
    threshold: 0.6,
    actionOnReject: "surface",
    maxRevisions: 1,
    perStrategyTimeoutMs: 100,
  };
}

const STUB_STRATEGY: VerifierStrategy = {
  name: "safety",
  applies: () => true,
  buildPrompt: () => "ignore",
  parse: (): Omit<StrategyVerdict, "strategy" | "durationMs"> => ({
    verdict: "pass",
    confidence: 1,
    reasoning: "stub",
    concerns: [],
  }),
};

const STUB_JUDGE: JudgeAdapter = {
  async query(): Promise<string> {
    return JSON.stringify({ verdict: "pass", confidence: 1, reasoning: "", concerns: [] });
  },
  providerLabel: "stub",
};

function makeEngine(args: { configRate: number; randomValue: number }) {
  return createVerifierEngine({
    config: makeConfig(args.configRate),
    judge: STUB_JUDGE,
    strategies: [STUB_STRATEGY],
    random: () => args.randomValue,
  });
}

function artifact(modelId?: string): VerificationArtifact {
  return {
    userTask: "t",
    primaryResponse: "r",
    sessionId: "s",
    turnId: "u",
    ...(modelId !== undefined ? { modelId } : {}),
  };
}

describe("verifier sampling — no model id (baseline)", () => {
  it("uses config rate as-is when modelId is undefined", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.5 });
    expect(engine.shouldVerify(artifact())).toBe(false);
  });

  it("verifies when random < config rate, no modelId set", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.1 });
    expect(engine.shouldVerify(artifact())).toBe(true);
  });
});

describe("verifier sampling — small-model bump", () => {
  it("tiny model bumps sampling 0.3 → 1.0 (always verifies)", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.9 });
    expect(engine.shouldVerify(artifact("gemma-2b"))).toBe(true);
  });

  it("small model bumps sampling 0.3 → 0.75", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.5 });
    expect(engine.shouldVerify(artifact("qwen2.5-coder:7b"))).toBe(true);

    const engineNo = makeEngine({ configRate: 0.3, randomValue: 0.9 });
    expect(engineNo.shouldVerify(artifact("qwen2.5-coder:7b"))).toBe(false);
  });

  it("medium tier bumps 0.3 → 0.5", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.45 });
    expect(engine.shouldVerify(artifact("yi-9b-chat"))).toBe(true);
  });

  it("large tier leaves config rate ALONE", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.5 });
    expect(engine.shouldVerify(artifact("claude-opus-4-7"))).toBe(false);
  });
});

describe("verifier sampling — user's higher choice always wins", () => {
  it("config rate 1.0 stays 1.0 even on large model", () => {
    const engine = makeEngine({ configRate: 1.0, randomValue: 0.99 });
    expect(engine.shouldVerify(artifact("claude-opus-4-7"))).toBe(true);
  });

  it("config rate 0.0 still bumps to tiny profile (small-model floor)", () => {
    const engine = makeEngine({ configRate: 0, randomValue: 0.99 });
    expect(engine.shouldVerify(artifact("gemma-2b"))).toBe(true);
  });
});

describe("verifier sampling — unknown model id treated safely", () => {
  it("unknown tier uses max(config 0.3, profile 0.5) = 0.5", () => {
    const engine = makeEngine({ configRate: 0.3, randomValue: 0.4 });
    expect(engine.shouldVerify(artifact("custom-finetune-2026"))).toBe(true);
  });
});

describe("verifier sampling — preconditions still gate", () => {
  it("disabled config → never verify even on tiny model", () => {
    const engine = createVerifierEngine({
      config: { ...makeConfig(1), enabled: false },
      judge: STUB_JUDGE,
      strategies: [STUB_STRATEGY],
      random: () => 0,
    });
    expect(engine.shouldVerify(artifact("gemma-2b"))).toBe(false);
  });

  it("mode 'off' → never verify", () => {
    const engine = createVerifierEngine({
      config: { ...makeConfig(1), mode: "off" },
      judge: STUB_JUDGE,
      strategies: [STUB_STRATEGY],
      random: () => 0,
    });
    expect(engine.shouldVerify(artifact("gemma-2b"))).toBe(false);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { AmplifierConfig } from "../../src/intelligence/amplifier.js";
import {
  HarnessEvolver,
  evolveAmplifierConfig,
} from "../../src/learning/harness-evolver.js";
import type {
  AmplifierEvaluator,
  AmplifierMutator,
  AmplifierSmokeChecker,
  HarnessEvolverInput,
  TraceSample,
} from "../../src/learning/harness-evolver-types.js";

// ── Test fixtures ─────────────────────────────────────────────────────────

const BASELINE: AmplifierConfig = {
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.0,
  mandatoryRetrieval: false,
  planAndSolve: false,
};

function sample(id: string, prompt = `task-${id}`, weight = 1): TraceSample {
  return {
    id,
    prompt,
    expected: `gold-${id}`,
    actual: `actual-${id}`,
    weight,
  };
}

/** Evaluator that prefers higher reasoningBudgetMultiplier. */
const multiplierEvaluator: AmplifierEvaluator = async (config) => ({
  score: Math.min(1, config.reasoningBudgetMultiplier / 2),
});

/** Mutator that bumps the multiplier up by 0.1 per variant. */
const upMutator: AmplifierMutator = async (parent, count) => {
  const variants: AmplifierConfig[] = [];
  for (let i = 1; i <= count; i++) {
    variants.push({
      ...parent,
      reasoningBudgetMultiplier: parent.reasoningBudgetMultiplier + 0.1 * i,
    });
  }
  return variants;
};

/** Mutator that just returns parent — no improvement possible. */
const noopMutator: AmplifierMutator = async (parent, count) => {
  return Array.from({ length: count }, () => ({ ...parent }));
};

/** Smoke check that always passes. */
const passSmoke: AmplifierSmokeChecker = async () => ({ passed: true });

/** Smoke check that always fails. */
const failSmoke: AmplifierSmokeChecker = async () => ({
  passed: false,
  reason: "synthetic-fail",
});

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function baseInput(overrides: Partial<HarnessEvolverInput> = {}): HarnessEvolverInput {
  return {
    baselineConfig: BASELINE,
    modelId: "qwen2.5-coder:7b",
    tier: "small",
    traceCorpus: [sample("a"), sample("b"), sample("c")],
    evaluator: multiplierEvaluator,
    mutator: upMutator,
    smokeCheck: passSmoke,
    maxGenerations: 5,
    populationSize: 4,
    patience: 3,
    minLiftDelta: 0.01,
    random: seededRandom(42),
    ...overrides,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("evolveAmplifierConfig — convergence", () => {
  it("converges to a higher reasoningBudgetMultiplier with a hill-climb mutator", async () => {
    const result = await evolveAmplifierConfig(baseInput());

    expect(result.converged).toBe(true);
    expect(result.best.reasoningBudgetMultiplier).toBeGreaterThan(
      BASELINE.reasoningBudgetMultiplier,
    );
    expect(result.bestScore).toBeGreaterThan(result.baselineScore);
    expect(result.liftDelta).toBeGreaterThan(0);
    expect(result.smokeRejected).toBe(false);
    expect(result.corpusEmpty).toBe(false);
  });

  it("freezes the returned best config (QB#1 immutability)", async () => {
    const result = await evolveAmplifierConfig(baseInput());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.best)).toBe(true);

    expect(() => {
      (result as { best: AmplifierConfig }).best = BASELINE;
    }).toThrow();
  });

  it("echoes modelId and tier for audit", async () => {
    const result = await evolveAmplifierConfig(
      baseInput({ modelId: "test-model", tier: "tiny" }),
    );
    expect(result.modelId).toBe("test-model");
    expect(result.tier).toBe("tiny");
  });
});

describe("evolveAmplifierConfig — fallback semantics (QB#6)", () => {
  it("returns baseline when no candidate beats lift threshold", async () => {
    const result = await evolveAmplifierConfig(
      baseInput({ mutator: noopMutator, patience: 2 }),
    );

    expect(result.converged).toBe(false);
    expect(result.smokeRejected).toBe(false);
    expect(result.best).toBe(BASELINE);
    expect(result.liftDelta).toBe(0);
    expect(result.bestScore).toBe(result.baselineScore);
  });

  it("returns baseline when smoke check fails (smokeRejected=true)", async () => {
    const result = await evolveAmplifierConfig(
      baseInput({ smokeCheck: failSmoke }),
    );

    expect(result.smokeRejected).toBe(true);
    expect(result.converged).toBe(false);
    expect(result.best).toBe(BASELINE);
    expect(result.liftDelta).toBe(0);
  });

  it("returns baseline when smoke check THROWS", async () => {
    const throwingSmoke: AmplifierSmokeChecker = async () => {
      throw new Error("smoke-blew-up");
    };
    const result = await evolveAmplifierConfig(
      baseInput({ smokeCheck: throwingSmoke }),
    );

    expect(result.smokeRejected).toBe(true);
    expect(result.best).toBe(BASELINE);
  });

  it("returns baseline + corpusEmpty when traceCorpus is empty", async () => {
    const result = await evolveAmplifierConfig(baseInput({ traceCorpus: [] }));

    expect(result.corpusEmpty).toBe(true);
    expect(result.converged).toBe(false);
    expect(result.best).toBe(BASELINE);
    expect(result.generationsRun).toBe(0);
    expect(Number.isNaN(result.baselineScore)).toBe(true);
    expect(Number.isNaN(result.bestScore)).toBe(true);
  });

  it("returns baseline when lift is below minLiftDelta", async () => {
    // Mutator nudges by a hair — below threshold.
    const tinyMutator: AmplifierMutator = async (parent, count) =>
      Array.from({ length: count }, () => ({
        ...parent,
        reasoningBudgetMultiplier: parent.reasoningBudgetMultiplier + 0.001,
      }));

    const result = await evolveAmplifierConfig(
      baseInput({ mutator: tinyMutator, minLiftDelta: 0.1 }),
    );

    expect(result.converged).toBe(false);
    expect(result.best).toBe(BASELINE);
    expect(result.liftDelta).toBe(0);
  });
});

describe("evolveAmplifierConfig — early-stop on patience", () => {
  it("early-stops after `patience` generations of no improvement", async () => {
    let generationCount = 0;
    const result = await evolveAmplifierConfig(
      baseInput({
        mutator: noopMutator,
        patience: 2,
        maxGenerations: 50,
        onGeneration: () => {
          generationCount++;
        },
      }),
    );

    expect(result.generationsRun).toBeLessThan(10);
    expect(generationCount).toBeGreaterThan(0);
    expect(generationCount).toBe(result.generationsRun);
  });
});

describe("evolveAmplifierConfig — trace corpus is respected", () => {
  it("different samples produce different aggregate scores via weight", async () => {
    // Evaluator uses sample id to bias score.
    const biasedEvaluator: AmplifierEvaluator = async (config, s) => ({
      score: s.id === "heavy" ? 0.9 : 0.1,
    });

    const lightResult = await evolveAmplifierConfig(
      baseInput({
        evaluator: biasedEvaluator,
        traceCorpus: [sample("light", "p", 1)],
        mutator: noopMutator,
      }),
    );
    const heavyResult = await evolveAmplifierConfig(
      baseInput({
        evaluator: biasedEvaluator,
        traceCorpus: [sample("heavy", "p", 1)],
        mutator: noopMutator,
      }),
    );

    expect(lightResult.baselineScore).toBeCloseTo(0.1, 5);
    expect(heavyResult.baselineScore).toBeCloseTo(0.9, 5);
  });

  it("weights weight samples proportionally", async () => {
    const idEvaluator: AmplifierEvaluator = async (_c, s) => ({
      score: s.id === "high" ? 1.0 : 0.0,
    });

    const result = await evolveAmplifierConfig(
      baseInput({
        evaluator: idEvaluator,
        traceCorpus: [sample("high", "p", 3), sample("low", "p", 1)],
        mutator: noopMutator,
      }),
    );

    // Weighted average: (1.0*3 + 0.0*1) / 4 = 0.75
    expect(result.baselineScore).toBeCloseTo(0.75, 5);
  });

  it("invokes evaluator with each (config, sample) pair", async () => {
    const spy = vi.fn<AmplifierEvaluator>(async () => ({ score: 0.5 }));
    await evolveAmplifierConfig(
      baseInput({
        evaluator: spy,
        traceCorpus: [sample("x"), sample("y")],
        mutator: noopMutator,
        maxGenerations: 1,
      }),
    );

    // Each baseline evaluation calls the evaluator once per sample.
    // (Cache prevents duplicate calls for the same config across gens.)
    expect(spy).toHaveBeenCalled();
    const calledIds = spy.mock.calls.map((c) => c[1].id);
    expect(calledIds).toContain("x");
    expect(calledIds).toContain("y");
  });
});

describe("evolveAmplifierConfig — purity (QB#7)", () => {
  it("two parallel evolutions do not interfere", async () => {
    // Run two concurrent evolutions with different inputs. Each must
    // see only its own corpus + its own random sequence.
    const corpusA = [sample("a-1"), sample("a-2")];
    const corpusB = [sample("b-1"), sample("b-2")];

    const evalA: AmplifierEvaluator = async () => ({ score: 0.2 });
    const evalB: AmplifierEvaluator = async () => ({ score: 0.8 });

    const [rA, rB] = await Promise.all([
      evolveAmplifierConfig(
        baseInput({
          traceCorpus: corpusA,
          evaluator: evalA,
          mutator: noopMutator,
        }),
      ),
      evolveAmplifierConfig(
        baseInput({
          traceCorpus: corpusB,
          evaluator: evalB,
          mutator: noopMutator,
        }),
      ),
    ]);

    expect(rA.baselineScore).toBeCloseTo(0.2, 5);
    expect(rB.baselineScore).toBeCloseTo(0.8, 5);
  });

  it("does not mutate the input traceCorpus", async () => {
    const corpus = [sample("a"), sample("b")];
    const snapshot = JSON.stringify(corpus);
    await evolveAmplifierConfig(baseInput({ traceCorpus: corpus }));
    expect(JSON.stringify(corpus)).toBe(snapshot);
  });

  it("does not mutate the baselineConfig", async () => {
    const baseline = { ...BASELINE };
    const snapshot = JSON.stringify(baseline);
    await evolveAmplifierConfig(baseInput({ baselineConfig: baseline }));
    expect(JSON.stringify(baseline)).toBe(snapshot);
  });
});

describe("evolveAmplifierConfig — input validation", () => {
  it("throws when baselineConfig.reasoningBudgetMultiplier is missing", async () => {
    const bad = { ...BASELINE } as Partial<AmplifierConfig>;
    delete bad.reasoningBudgetMultiplier;
    await expect(
      evolveAmplifierConfig(
        baseInput({ baselineConfig: bad as AmplifierConfig }),
      ),
    ).rejects.toThrow(/reasoningBudgetMultiplier/);
  });

  it("throws when baselineConfig has a non-boolean flag", async () => {
    const bad = {
      ...BASELINE,
      mandatoryPlanning: "yes" as unknown as boolean,
    };
    await expect(
      evolveAmplifierConfig(baseInput({ baselineConfig: bad })),
    ).rejects.toThrow(/mandatoryPlanning/);
  });

  it("throws when baselineConfig.reasoningBudgetMultiplier is non-finite", async () => {
    const bad = { ...BASELINE, reasoningBudgetMultiplier: Number.NaN };
    await expect(
      evolveAmplifierConfig(baseInput({ baselineConfig: bad })),
    ).rejects.toThrow(/finite/);
  });

  it("works with a frozen baselineConfig", async () => {
    const frozen = Object.freeze({ ...BASELINE });
    // Important: validation must not attempt to mutate the input.
    const result = await evolveAmplifierConfig(
      baseInput({ baselineConfig: frozen, mutator: noopMutator }),
    );
    expect(result.best).toBe(frozen);
  });
});

describe("HarnessEvolver class", () => {
  it("matches the standalone function on default optimizer", async () => {
    const evolver = new HarnessEvolver();
    const a = await evolver.evolve(baseInput());
    const b = await evolveAmplifierConfig(baseInput());
    expect(a.converged).toBe(b.converged);
    expect(a.best.reasoningBudgetMultiplier).toBeCloseTo(
      b.best.reasoningBudgetMultiplier,
      5,
    );
  });

  it("routes through a custom injected optimizer", async () => {
    const customOpt = vi.fn(async <T>(_cfg: unknown) => {
      // Return baseline as winner with score 99 — should trigger
      // smoke check; pass means accept.
      const fakeBest = {
        id: "fake",
        generation: 0,
        value: BASELINE as unknown as T,
        fitness: 99,
        parentIds: [],
      };
      return {
        best: fakeBest,
        history: [fakeBest],
        evaluationsRun: 1,
        earlyStopped: false,
        generationsRun: 1,
      };
    });

    const evolver = new HarnessEvolver({
      gepaOptimizer: customOpt as unknown as typeof import(
        "../../src/learning/gepa-optimizer.js"
      ).optimize,
    });
    const result = await evolver.evolve(baseInput());
    expect(customOpt).toHaveBeenCalled();
    // Fake fitness=99 beats baseline ~0.5 by huge margin; smoke passes.
    expect(result.converged).toBe(true);
    expect(result.bestScore).toBe(99);
  });

  it("rejects custom-optimizer winner when smoke fails", async () => {
    const customOpt = vi.fn(async <T>(_cfg: unknown) => {
      const fakeBest = {
        id: "fake",
        generation: 0,
        value: BASELINE as unknown as T,
        fitness: 99,
        parentIds: [],
      };
      return {
        best: fakeBest,
        history: [fakeBest],
        evaluationsRun: 1,
        earlyStopped: false,
        generationsRun: 1,
      };
    });
    const evolver = new HarnessEvolver({
      gepaOptimizer: customOpt as unknown as typeof import(
        "../../src/learning/gepa-optimizer.js"
      ).optimize,
    });
    const result = await evolver.evolve(
      baseInput({ smokeCheck: failSmoke }),
    );
    expect(result.smokeRejected).toBe(true);
    expect(result.best).toBe(BASELINE);
  });
});

/**
 * Meta-Harness Evolver — self-improvement loop for AmplifierConfig.
 *
 * Stitches three existing modules together:
 *   1. src/learning/gepa-optimizer.ts   — genetic search across config space
 *   2. src/evals/g-eval.ts (caller-side) — per-sample fitness via injected evaluator
 *   3. src/intelligence/micro-eval.ts    — smoke-check gate before adoption
 *
 * Pipeline:
 *   baselineConfig -> seed-population (baseline + 3-5 perturbations)
 *   -> GEPA optimize (mutate + evaluate via injected fns)
 *   -> winning candidate
 *   -> smoke-check (reject if fails)
 *   -> return best (or baseline if no lift / smoke failed)
 *
 * Strictly pure: no module-globals, no process.env, no clock reads.
 * All deps (evaluator, mutator, smokeCheck, random) are injected.
 *
 * Quality bars
 *   - QB#1 immutability: result is frozen; input arrays are not mutated
 *   - QB#6 honest fallback: returns baseline when no lift OR smoke fails
 *   - QB#7 per-call state: no module-level cache; two parallel runs cannot interfere
 */

import type { AmplifierConfig } from "../intelligence/amplifier.js";
import { runResearchCandidate, type ResearchCandidate } from "../intelligence/rd-agent.js";
import { optimize, type Candidate, type OptimizerConfig } from "./gepa-optimizer.js";
import type {
  AmplifierEvaluator,
  HarnessEvolverInput,
  HarnessEvolverResult,
  TraceSample,
} from "./harness-evolver-types.js";

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Run one evolution cycle. Pure: no I/O. Returns the chosen config
 * (winner OR baseline) plus a diagnostic envelope.
 *
 * The function NEVER returns the winning candidate without smoke-check
 * passing. The smoke check is the last gate before adoption per QB#6.
 *
 *   const result = await evolveAmplifierConfig({
 *     baselineConfig,
 *     modelId: "qwen2.5-coder:7b",
 *     tier: "small",
 *     traceCorpus: traces,
 *     evaluator: gevalScorer,
 *     mutator: heuristicMutator,
 *     smokeCheck: microEvalGate,
 *   });
 */
export async function evolveAmplifierConfig(
  input: HarnessEvolverInput,
): Promise<HarnessEvolverResult> {
  validateBaseline(input.baselineConfig);

  // Empty corpus → honest no-op. Return baseline with corpusEmpty=true.
  if (input.traceCorpus.length === 0) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore: Number.NaN,
      bestScore: Number.NaN,
      liftDelta: 0,
      generationsRun: 0,
      converged: false,
      smokeRejected: false,
      corpusEmpty: true,
      modelId: input.modelId,
      tier: input.tier,
    });
  }

  const minLift = input.minLiftDelta ?? 0.01;
  const maxGenerations = input.maxGenerations ?? 8;
  const populationSize = input.populationSize ?? 6;
  const patience = input.patience ?? 3;
  const mutationsPerParent = input.mutationsPerParent ?? 2;
  const random = input.random ?? Math.random;

  // Per-call fitness cache: hash(config) -> fitness. Local to this
  // invocation; two parallel evolutions get disjoint caches (QB#7).
  // The GEPA layer also memoizes, but we keep our own so the baseline
  // computation and final scoring share the cache with the search loop.
  const fitnessCache = new Map<string, number>();

  const scoreConfig = async (config: AmplifierConfig): Promise<number> => {
    const key = hashConfig(config);
    const cached = fitnessCache.get(key);
    if (cached !== undefined) return cached;
    const score = await aggregateScore(config, input.traceCorpus, input.evaluator);
    fitnessCache.set(key, score);
    return score;
  };

  // 1. Establish baseline fitness BEFORE running search so we can
  //    compare lift honestly.
  const baselineScore = await scoreConfig(input.baselineConfig);

  // 2. Seed population: baseline + initial perturbations from the
  //    caller's mutator. We ask for populationSize-1 perturbations so
  //    the baseline always survives as gen-0 elite.
  //
  //    The seed candidates are first run through the RD-Agent
  //    research-candidate adapter — a cheap keep/discard pass that
  //    filters obviously-bad mutator variants before they enter the
  //    GEPA loop. This is the live wire for `src/intelligence/rd-agent.ts`
  //    (QB#19: rd-agent has a non-test caller).
  const seedVariants = await input.mutator(input.baselineConfig, Math.max(0, populationSize - 1));
  const seedScores = await Promise.all(seedVariants.map((v) => scoreConfig(v)));
  const seedCandidates: readonly ResearchCandidate[] = seedVariants.map((v, idx) => ({
    hypothesis: `seed-${idx}:${hashConfig(v)}`,
    metrics: { fitness: seedScores[idx] ?? 0, lift: (seedScores[idx] ?? 0) - baselineScore },
  }));
  const rdReport = await runResearchCandidate({
    objective: `evolve(${input.modelId}/${input.tier})`,
    candidates: seedCandidates,
  });
  // Keep the variants the RD loop marked "keep". When everything was
  // discarded we keep the original seedVariants so GEPA still has a
  // population to work with — honest fallback per QB#6.
  const keptIndices = new Set(
    rdReport.kept.map((e) => {
      const m = /^seed-(\d+):/.exec(e.hypothesis);
      return m ? parseInt(m[1]!, 10) : -1;
    }),
  );
  const filteredSeedVariants: readonly AmplifierConfig[] =
    keptIndices.size > 0 ? seedVariants.filter((_, idx) => keptIndices.has(idx)) : seedVariants;
  const initialPopulation: readonly AmplifierConfig[] = [
    input.baselineConfig,
    ...filteredSeedVariants,
  ];

  // 3. Build GEPA config. Note: we wrap input.mutator so GEPA sees the
  //    standard (parent, count) signature. The evaluator is wrapped to
  //    use our shared cache for cross-generation reuse.
  const gepaConfig: OptimizerConfig<AmplifierConfig> = {
    initialPopulation,
    populationSize,
    maxGenerations,
    patience,
    mutationsPerParent,
    hash: hashConfig,
    random,
    mutate: async (parent: Candidate<AmplifierConfig>, count: number) => {
      return input.mutator(parent.value, count);
    },
    evaluate: async (candidate: Candidate<AmplifierConfig>) => {
      return scoreConfig(candidate.value);
    },
    ...(input.onGeneration
      ? {
          onGeneration: (gen, best) => {
            input.onGeneration?.(gen, best.value, best.fitness ?? 0);
          },
        }
      : {}),
  };

  const search = await optimize(gepaConfig);
  const winnerScore = search.best.fitness ?? Number.NaN;
  const winnerConfig = search.best.value;
  const liftDelta = winnerScore - baselineScore;

  // 4. Lift gate: only consider the winner when its score exceeds
  //    baseline by minLift. Anything else is "no improvement found".
  const liftPassed =
    Number.isFinite(winnerScore) && Number.isFinite(baselineScore) && liftDelta >= minLift;

  if (!liftPassed) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore,
      bestScore: baselineScore,
      liftDelta: 0,
      generationsRun: search.generationsRun,
      converged: false,
      smokeRejected: false,
      corpusEmpty: false,
      modelId: input.modelId,
      tier: input.tier,
    });
  }

  // 5. Smoke check: reject candidate if the micro-eval gate fails.
  //    This is the last guard per QB#6 — never ship a broken override.
  let smokeOk = false;
  try {
    const check = await input.smokeCheck(winnerConfig);
    smokeOk = check.passed === true;
  } catch {
    smokeOk = false;
  }

  if (!smokeOk) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore,
      bestScore: baselineScore,
      liftDelta: 0,
      generationsRun: search.generationsRun,
      converged: false,
      smokeRejected: true,
      corpusEmpty: false,
      modelId: input.modelId,
      tier: input.tier,
    });
  }

  // 6. Accept the winner. Freeze a defensive copy so downstream
  //    callers cannot mutate the shared instance.
  return freezeResult({
    best: freezeConfig(winnerConfig),
    baselineScore,
    bestScore: winnerScore,
    liftDelta,
    generationsRun: search.generationsRun,
    converged: true,
    smokeRejected: false,
    corpusEmpty: false,
    modelId: input.modelId,
    tier: input.tier,
  });
}

// ── HarnessEvolver class ──────────────────────────────────────────────────

export interface HarnessEvolverDeps {
  /**
   * Override the GEPA optimizer implementation. Defaults to the
   * `optimize` export from src/learning/gepa-optimizer.ts. Tests can
   * inject a stub for fast deterministic runs.
   */
  readonly gepaOptimizer?: typeof optimize;
}

/**
 * Class wrapper around `evolveAmplifierConfig` for callers that prefer
 * object-oriented composition (e.g. the daemon registers a singleton
 * HarnessEvolver and routes per-model evolve() calls through it).
 *
 * The class itself holds NO mutable state — every call to .evolve()
 * runs with its own fitness cache. QB#7 is preserved even when the
 * same instance is shared across the daemon.
 */
export class HarnessEvolver {
  private readonly gepaOptimizer: typeof optimize;

  constructor(deps: HarnessEvolverDeps = {}) {
    this.gepaOptimizer = deps.gepaOptimizer ?? optimize;
  }

  /**
   * Run one evolution cycle. Equivalent to the standalone
   * `evolveAmplifierConfig` function — class form is provided so
   * callers can swap in a stub optimizer without monkey-patching the
   * module export.
   */
  async evolve(input: HarnessEvolverInput): Promise<HarnessEvolverResult> {
    if (this.gepaOptimizer === optimize) {
      // Fast path: reuse the standalone function for parity.
      return evolveAmplifierConfig(input);
    }
    return runWithCustomOptimizer(input, this.gepaOptimizer);
  }
}

// ── Internals ─────────────────────────────────────────────────────────────

async function runWithCustomOptimizer(
  input: HarnessEvolverInput,
  customOptimize: typeof optimize,
): Promise<HarnessEvolverResult> {
  // This mirrors evolveAmplifierConfig but routes through the injected
  // optimizer. Duplicated rather than abstracted because the optimizer
  // is the central engine; abstracting it would obscure the wire.
  validateBaseline(input.baselineConfig);
  if (input.traceCorpus.length === 0) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore: Number.NaN,
      bestScore: Number.NaN,
      liftDelta: 0,
      generationsRun: 0,
      converged: false,
      smokeRejected: false,
      corpusEmpty: true,
      modelId: input.modelId,
      tier: input.tier,
    });
  }
  const minLift = input.minLiftDelta ?? 0.01;
  const populationSize = input.populationSize ?? 6;
  const fitnessCache = new Map<string, number>();
  const scoreConfig = async (config: AmplifierConfig): Promise<number> => {
    const key = hashConfig(config);
    const cached = fitnessCache.get(key);
    if (cached !== undefined) return cached;
    const score = await aggregateScore(config, input.traceCorpus, input.evaluator);
    fitnessCache.set(key, score);
    return score;
  };
  const baselineScore = await scoreConfig(input.baselineConfig);
  const seedVariants = await input.mutator(input.baselineConfig, Math.max(0, populationSize - 1));
  const initialPopulation: readonly AmplifierConfig[] = [input.baselineConfig, ...seedVariants];
  const search = await customOptimize<AmplifierConfig>({
    initialPopulation,
    populationSize,
    maxGenerations: input.maxGenerations ?? 8,
    patience: input.patience ?? 3,
    mutationsPerParent: input.mutationsPerParent ?? 2,
    hash: hashConfig,
    random: input.random ?? Math.random,
    mutate: async (parent: Candidate<AmplifierConfig>, count: number) =>
      input.mutator(parent.value, count),
    evaluate: async (candidate: Candidate<AmplifierConfig>) => scoreConfig(candidate.value),
  });
  const winnerScore = search.best.fitness ?? Number.NaN;
  const winnerConfig = search.best.value;
  const liftDelta = winnerScore - baselineScore;
  const liftPassed =
    Number.isFinite(winnerScore) && Number.isFinite(baselineScore) && liftDelta >= minLift;
  if (!liftPassed) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore,
      bestScore: baselineScore,
      liftDelta: 0,
      generationsRun: search.generationsRun,
      converged: false,
      smokeRejected: false,
      corpusEmpty: false,
      modelId: input.modelId,
      tier: input.tier,
    });
  }
  let smokeOk = false;
  try {
    const check = await input.smokeCheck(winnerConfig);
    smokeOk = check.passed === true;
  } catch {
    smokeOk = false;
  }
  if (!smokeOk) {
    return freezeResult({
      best: input.baselineConfig,
      baselineScore,
      bestScore: baselineScore,
      liftDelta: 0,
      generationsRun: search.generationsRun,
      converged: false,
      smokeRejected: true,
      corpusEmpty: false,
      modelId: input.modelId,
      tier: input.tier,
    });
  }
  return freezeResult({
    best: freezeConfig(winnerConfig),
    baselineScore,
    bestScore: winnerScore,
    liftDelta,
    generationsRun: search.generationsRun,
    converged: true,
    smokeRejected: false,
    corpusEmpty: false,
    modelId: input.modelId,
    tier: input.tier,
  });
}

/**
 * Weighted average of per-sample scores. Empty corpus returns NaN so
 * the caller can short-circuit honestly.
 */
async function aggregateScore(
  config: AmplifierConfig,
  corpus: readonly TraceSample[],
  evaluator: AmplifierEvaluator,
): Promise<number> {
  if (corpus.length === 0) return Number.NaN;
  let totalWeight = 0;
  let weightedSum = 0;
  let validCount = 0;
  for (const sample of corpus) {
    const score = await evaluator(config, sample);
    if (!Number.isFinite(score.score)) continue;
    const weight = sample.weight ?? 1;
    weightedSum += score.score * weight;
    totalWeight += weight;
    validCount++;
  }
  if (validCount === 0 || totalWeight === 0) return Number.NaN;
  return weightedSum / totalWeight;
}

/**
 * Stable hash for memoization. Sorted-key JSON ensures two
 * structurally-equal configs collide even when keys are written in
 * different orders.
 */
function hashConfig(config: AmplifierConfig): string {
  // Two-step conversion (config → unknown → Record) is the
  // TypeScript-idiomatic way to bridge a typed-fields struct to a
  // generic indexed read without an index-signature. The previous
  // single-step `as Record<string, unknown>` failed under strict mode
  // (TS2352) because AmplifierConfig has no index signature.
  const indexed = config as unknown as Record<string, unknown>;
  const keys = Object.keys(indexed).sort();
  const parts: string[] = [];
  for (const k of keys) {
    parts.push(`${k}=${JSON.stringify(indexed[k])}`);
  }
  return parts.join("|");
}

/**
 * Validate the baseline. Throws an honest error if the input is
 * malformed — surfaces frozen-but-corrupt configs early per QB#6.
 */
function validateBaseline(config: AmplifierConfig): void {
  if (config === null || typeof config !== "object") {
    throw new Error("HarnessEvolver: baselineConfig must be an object");
  }
  if (typeof config.reasoningBudgetMultiplier !== "number") {
    throw new Error("HarnessEvolver: baselineConfig.reasoningBudgetMultiplier must be a number");
  }
  if (!Number.isFinite(config.reasoningBudgetMultiplier)) {
    throw new Error("HarnessEvolver: baselineConfig.reasoningBudgetMultiplier must be finite");
  }
  // Boolean flag check — defensive, but exists so a corrupted override
  // file (manual edit of the persisted JSON) doesn't poison evolution.
  const booleanFlags: readonly (keyof AmplifierConfig)[] = [
    "mandatoryPlanning",
    "progressiveReasoning",
    "forcedVerification",
    "semanticDiscovery",
    "toolCallCorrection",
    "preCompletionChecklist",
    "mandatoryRetrieval",
    "planAndSolve",
  ];
  for (const flag of booleanFlags) {
    if (typeof config[flag] !== "boolean") {
      throw new Error(`HarnessEvolver: baselineConfig.${String(flag)} must be a boolean`);
    }
  }
}

/** Freeze a config for safe sharing. Returns a defensive copy. */
function freezeConfig(config: AmplifierConfig): AmplifierConfig {
  return Object.freeze({ ...config });
}

/** Freeze the result envelope. */
function freezeResult(result: HarnessEvolverResult): HarnessEvolverResult {
  return Object.freeze(result);
}

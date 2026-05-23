/**
 * `wotann ow harness-evolve` - live CLI wire for the Meta-Harness Evolver.
 *
 * Runs the GEPA-backed amplifier evolver over a local historical trace
 * corpus. This is an offline heuristic loop: it does not pretend to replay
 * a model call, and the output records the corpus size plus scoring method.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import type { AmplifierConfig } from "../../intelligence/amplifier.js";
import { getAmplifierConfigForModel } from "../../intelligence/amplifier-config-selector.js";
import { classifyModelSize } from "../../providers/model-size-classifier.js";
import { evolveAmplifierConfig } from "../../learning/harness-evolver.js";
import type {
  EvalScore,
  HarnessEvolverResult,
  TraceSample,
} from "../../learning/harness-evolver-types.js";

interface HarnessEvolveCliOpts {
  readonly model: string;
  readonly traces: string;
  readonly baseline?: string;
  readonly out?: string;
  readonly maxGenerations?: string;
  readonly population?: string;
}

export interface HarnessEvolveRunInput {
  readonly modelId: string;
  readonly traceCorpus: readonly TraceSample[];
  readonly baselineConfig?: AmplifierConfig;
  readonly maxGenerations?: number;
  readonly populationSize?: number;
}

export interface HarnessEvolveEnvelope {
  readonly source: "wotann-offline-trace-harness-evolver";
  readonly scoring: "lexical-overlap-plus-config-need-fit";
  readonly corpusCount: number;
  readonly modelId: string;
  readonly tier: ReturnType<typeof classifyModelSize>["tier"];
  readonly result: HarnessEvolverResult;
}

export interface HarnessEvolveFileOptions {
  readonly model: string;
  readonly traces: string;
  readonly baseline?: string;
  readonly maxGenerations?: string;
  readonly population?: string;
}

const CONFIG_FLAGS = [
  "mandatoryPlanning",
  "progressiveReasoning",
  "forcedVerification",
  "semanticDiscovery",
  "toolCallCorrection",
  "preCompletionChecklist",
  "mandatoryRetrieval",
  "planAndSolve",
  "injectExemplars",
] as const satisfies readonly (keyof AmplifierConfig)[];

export function registerHarnessEvolveWire(parent: Command): void {
  parent
    .command("harness-evolve")
    .description("Evolve amplifier config from a local historical trace corpus")
    .requiredOption("--model <id>", "Model id whose tier should be evolved")
    .requiredOption("--traces <path>", "JSON array of {id,prompt,expected,actual,weight?} traces")
    .option("--baseline <path>", "Optional baseline AmplifierConfig JSON")
    .option("--out <path>", "Write JSON result to path instead of stdout")
    .option("--max-generations <n>", "GEPA max generations", "8")
    .option("--population <n>", "GEPA population size", "6")
    .action(async (opts: HarnessEvolveCliOpts) => {
      try {
        const result = await runHarnessEvolveFromFiles(opts);
        const body = `${JSON.stringify(result, null, 2)}\n`;
        if (opts.out) {
          await fs.writeFile(opts.out, body, "utf-8");
          process.stdout.write(`[harness-evolve] wrote result -> ${opts.out}\n`);
          process.exit(0);
        }
        process.stdout.write(body);
        process.exit(0);
      } catch (err) {
        process.stderr.write(`[harness-evolve] error: ${err instanceof Error ? err.message : err}\n`);
        process.exit(1);
      }
    });
}

export async function runHarnessEvolveFromFiles(
  opts: HarnessEvolveFileOptions,
): Promise<HarnessEvolveEnvelope> {
  const traces = parseTraceCorpus(await readJson(opts.traces), opts.traces);
  const baseline = opts.baseline
    ? parseAmplifierConfig(await readJson(opts.baseline), opts.baseline)
    : undefined;
  return runHarnessEvolve({
    modelId: opts.model,
    traceCorpus: traces,
    ...(baseline ? { baselineConfig: baseline } : {}),
    maxGenerations: parsePositiveInteger(opts.maxGenerations, "--max-generations"),
    populationSize: parsePositiveInteger(opts.population, "--population"),
  });
}

export async function runHarnessEvolve(input: HarnessEvolveRunInput): Promise<HarnessEvolveEnvelope> {
  const classified = classifyModelSize(input.modelId);
  const baselineConfig = input.baselineConfig ?? getAmplifierConfigForModel(input.modelId);
  const result = await evolveAmplifierConfig({
    baselineConfig,
    modelId: input.modelId,
    tier: classified.tier,
    traceCorpus: input.traceCorpus,
    evaluator: scoreTraceAgainstConfig,
    mutator: deterministicMutator,
    smokeCheck: smokeCheckAmplifierConfig,
    maxGenerations: input.maxGenerations ?? 8,
    populationSize: input.populationSize ?? 6,
    random: seededRandom(0x7a17c0de),
  });

  return Object.freeze({
    source: "wotann-offline-trace-harness-evolver",
    scoring: "lexical-overlap-plus-config-need-fit",
    corpusCount: input.traceCorpus.length,
    modelId: input.modelId,
    tier: classified.tier,
    result,
  });
}

async function readJson(path: string): Promise<unknown> {
  const raw = await fs.readFile(path, "utf-8");
  return JSON.parse(raw) as unknown;
}

function parseTraceCorpus(value: unknown, source: string): readonly TraceSample[] {
  if (!Array.isArray(value)) {
    throw new Error(`${source} must contain a JSON array of trace samples`);
  }
  return value.map((item, index) => {
    if (!isRecord(item)) throw new Error(`${source}[${index}] must be an object`);
    const id = item["id"];
    const prompt = item["prompt"];
    const expected = item["expected"];
    const actual = item["actual"];
    const weight = item["weight"];
    if (typeof id !== "string" || id.length === 0) {
      throw new Error(`${source}[${index}].id must be a non-empty string`);
    }
    if (typeof prompt !== "string" || typeof expected !== "string" || typeof actual !== "string") {
      throw new Error(`${source}[${index}] must include string prompt, expected, and actual`);
    }
    if (weight !== undefined && (typeof weight !== "number" || !Number.isFinite(weight))) {
      throw new Error(`${source}[${index}].weight must be a finite number when present`);
    }
    return Object.freeze({
      id,
      prompt,
      expected,
      actual,
      ...(weight !== undefined ? { weight } : {}),
    });
  });
}

function parseAmplifierConfig(value: unknown, source: string): AmplifierConfig {
  if (!isRecord(value)) throw new Error(`${source} must contain an AmplifierConfig object`);
  const config = value;
  const readBoolean = (key: (typeof CONFIG_FLAGS)[number]): boolean => {
    const field = config[key];
    if (typeof field !== "boolean") throw new Error(`${source}.${key} must be a boolean`);
    return field;
  };
  if (
    typeof config.reasoningBudgetMultiplier !== "number" ||
    !Number.isFinite(config.reasoningBudgetMultiplier)
  ) {
    throw new Error(`${source}.reasoningBudgetMultiplier must be a finite number`);
  }
  return Object.freeze({
    mandatoryPlanning: readBoolean("mandatoryPlanning"),
    progressiveReasoning: readBoolean("progressiveReasoning"),
    forcedVerification: readBoolean("forcedVerification"),
    semanticDiscovery: readBoolean("semanticDiscovery"),
    toolCallCorrection: readBoolean("toolCallCorrection"),
    preCompletionChecklist: readBoolean("preCompletionChecklist"),
    reasoningBudgetMultiplier: config.reasoningBudgetMultiplier,
    mandatoryRetrieval: readBoolean("mandatoryRetrieval"),
    planAndSolve: readBoolean("planAndSolve"),
    injectExemplars: readBoolean("injectExemplars"),
  });
}

function parsePositiveInteger(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return n;
}

async function scoreTraceAgainstConfig(
  config: AmplifierConfig,
  sample: TraceSample,
): Promise<EvalScore> {
  const overlap = lexicalOverlap(sample.expected, sample.actual);
  const needs = inferTraceNeeds(sample);
  const fit = configNeedFit(config, needs);
  const reasoningPenalty =
    config.reasoningBudgetMultiplier > needs.maxReasoningMultiplier
      ? (config.reasoningBudgetMultiplier - needs.maxReasoningMultiplier) * 0.08
      : 0;
  const score = clamp(overlap * 0.7 + fit * 0.3 - reasoningPenalty, 0, 1);
  return {
    score,
    reasoning: `overlap=${overlap.toFixed(3)} fit=${fit.toFixed(3)} penalty=${reasoningPenalty.toFixed(3)}`,
  };
}

async function deterministicMutator(
  parent: AmplifierConfig,
  count: number,
): Promise<readonly AmplifierConfig[]> {
  const variants: AmplifierConfig[] = [];
  for (let i = 0; i < count; i++) {
    const flag = CONFIG_FLAGS[i % CONFIG_FLAGS.length] ?? "mandatoryPlanning";
    const delta = [-0.2, -0.1, 0.1, 0.2][Math.floor(i / CONFIG_FLAGS.length) % 4] ?? 0.1;
    const next: AmplifierConfig = Object.freeze({
      ...parent,
      [flag]: !parent[flag],
      reasoningBudgetMultiplier: clamp(parent.reasoningBudgetMultiplier + delta, 0.75, 2.0),
    });
    variants.push(next);
  }
  return variants;
}

async function smokeCheckAmplifierConfig(
  config: AmplifierConfig,
): Promise<{ readonly passed: boolean; readonly reason?: string }> {
  const enabled = CONFIG_FLAGS.filter((flag) => config[flag] === true).length;
  if (enabled === 0) return { passed: false, reason: "all amplifier guardrails disabled" };
  if (config.reasoningBudgetMultiplier < 0.75 || config.reasoningBudgetMultiplier > 2) {
    return { passed: false, reason: "reasoningBudgetMultiplier outside supported range" };
  }
  return { passed: true };
}

function inferTraceNeeds(sample: TraceSample) {
  const text = `${sample.prompt}\n${sample.expected}\n${sample.actual}`.toLowerCase();
  const complex =
    /\b(refactor|debug|bug|test|compile|error|architecture|multi-file|regression)\b/.test(text);
  const missingTool =
    /\b(tool|command|bash|file|grep|edit|patch|search|read|write)\b/.test(sample.expected) &&
    lexicalOverlap(sample.expected, sample.actual) < 0.65;
  const retrieval =
    /\b(context|memory|retrieve|search|docs|source|references?)\b/.test(sample.prompt);
  return Object.freeze({
    planning: complex,
    verification: /\b(test|verify|typecheck|lint|regression)\b/.test(text),
    discovery: /\b(file|module|import|dependency|source)\b/.test(text),
    toolCorrection: missingTool,
    retrieval,
    exemplars: /\b(format|schema|json|yaml|example)\b/.test(text),
    maxReasoningMultiplier: complex ? 1.6 : 1.2,
  });
}

function configNeedFit(config: AmplifierConfig, needs: ReturnType<typeof inferTraceNeeds>): number {
  const checks = [
    config.mandatoryPlanning === needs.planning,
    config.progressiveReasoning === needs.planning,
    config.forcedVerification === needs.verification,
    config.semanticDiscovery === needs.discovery,
    config.toolCallCorrection === needs.toolCorrection,
    config.preCompletionChecklist === needs.verification,
    config.mandatoryRetrieval === needs.retrieval,
    config.planAndSolve === needs.planning,
    config.injectExemplars === needs.exemplars,
  ];
  return checks.filter(Boolean).length / checks.length;
}

function lexicalOverlap(expected: string, actual: string): number {
  const expectedTokens = tokenize(expected);
  const actualTokens = new Set(tokenize(actual));
  if (expectedTokens.length === 0) return actualTokens.size === 0 ? 1 : 0;
  let hits = 0;
  for (const token of expectedTokens) {
    if (actualTokens.has(token)) hits++;
  }
  return hits / expectedTokens.length;
}

function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/g)
    .filter((token) => token.length >= 3);
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

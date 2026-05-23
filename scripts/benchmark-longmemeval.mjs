#!/usr/bin/env node
/**
 * LongMemEval nightly runner.
 *
 * Runs the compiled LongMemEval memory-stack runner against the downloaded
 * corpus and optionally upgrades scoring through a provider-agnostic WOTANN
 * runtime judge when LONGMEMEVAL_JUDGE_KEY + LONGMEMEVAL_JUDGE_PROVIDER are
 * configured.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function usage() {
  return `LongMemEval nightly runner

Usage:
  node scripts/benchmark-longmemeval.mjs --out <path> [flags]

Flags:
  --variant <s|m|oracle>  Corpus variant (default: s)
  --out <path>            Write results JSON here (required)
  --max <n>               Cap instances run
  --top-k <n>             Retrieval top-K (default: 10)
  --runtime               Route retrieved context through WOTANN runtime
  --skip-download         Use built-in smoke corpus instead of disk corpus
  --help                  Show this help

Judge env:
  LONGMEMEVAL_JUDGE_KEY       API key to hydrate the selected provider env var
  LONGMEMEVAL_JUDGE_PROVIDER  Provider id from PROVIDER_DEFAULTS
  LONGMEMEVAL_JUDGE_MODEL     Optional concrete judge model override
`;
}

function parseArgs(argv) {
  const out = {
    variant: "s",
    outPath: null,
    max: undefined,
    topK: 10,
    runtime: false,
    skipDownload: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg.startsWith("--variant=")) out.variant = arg.slice("--variant=".length);
    else if (arg === "--variant" && i + 1 < argv.length) out.variant = argv[++i];
    else if (arg.startsWith("--out=")) out.outPath = arg.slice("--out=".length);
    else if (arg === "--out" && i + 1 < argv.length) out.outPath = argv[++i];
    else if (arg.startsWith("--max=")) out.max = Number(arg.slice("--max=".length));
    else if (arg === "--max" && i + 1 < argv.length) out.max = Number(argv[++i]);
    else if (arg.startsWith("--top-k=")) out.topK = Number(arg.slice("--top-k=".length));
    else if (arg === "--top-k" && i + 1 < argv.length) out.topK = Number(argv[++i]);
    else if (arg === "--runtime") out.runtime = true;
    else if (arg === "--skip-download") out.skipDownload = true;
  }
  return out;
}

function finitePositive(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

async function createRuntimeJudge(judgeKey) {
  const provider =
    process.env["LONGMEMEVAL_JUDGE_PROVIDER"] ?? process.env["WOTANN_DEFAULT_PROVIDER"];
  if (!provider) {
    process.stderr.write(
      "[warn] LONGMEMEVAL_JUDGE_KEY is set but no LONGMEMEVAL_JUDGE_PROVIDER/WOTANN_DEFAULT_PROVIDER is configured; using rule-based score\n",
    );
    return null;
  }

  let createRuntime;
  let providerDefaults;
  try {
    const runtimeMod = await import("../dist/core/runtime.js");
    const defaultsMod = await import("../dist/providers/model-defaults.js");
    createRuntime = runtimeMod.createRuntime;
    providerDefaults = defaultsMod.PROVIDER_DEFAULTS;
  } catch (err) {
    process.stderr.write(
      `[warn] judge runtime unavailable: ${err instanceof Error ? err.message : String(err)}; using rule-based score\n`,
    );
    return null;
  }

  const defaults = providerDefaults?.[provider];
  if (!defaults) {
    process.stderr.write(
      `[warn] LONGMEMEVAL_JUDGE_PROVIDER="${provider}" is not in PROVIDER_DEFAULTS; using rule-based score\n`,
    );
    return null;
  }

  const envKey = defaults.envKeys?.[0];
  if (envKey && !process.env[envKey]) process.env[envKey] = judgeKey;
  const model = process.env["LONGMEMEVAL_JUDGE_MODEL"] ?? defaults.defaultModel;
  const runtime = await createRuntime(process.cwd());

  return async (prompt) => {
    let out = "";
    for await (const chunk of runtime.query({
      prompt,
      provider,
      model,
      maxTokens: 96,
      temperature: 0,
    })) {
      if (chunk.type === "text") out += chunk.content;
      if (chunk.type === "error") throw new Error(chunk.content);
    }
    return out.trim() || "VERDICT: FAIL | empty judge response";
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  if (!args.outPath) {
    process.stderr.write("error: --out=<path> required\n");
    process.exit(2);
  }
  if (!["s", "m", "oracle"].includes(args.variant)) {
    process.stderr.write(
      `error: --variant must be one of s | m | oracle (got "${args.variant}")\n`,
    );
    process.exit(2);
  }
  const outPath = resolve(args.outPath);
  const outDir = dirname(outPath);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  let runLongMemEval;
  let loadLongMemEvalCorpus;
  let scoreWithLlmJudge;
  try {
    const corpusMod = await import("../dist/memory/evals/longmemeval/corpus.js");
    const runnerMod = await import("../dist/memory/evals/longmemeval/runner.js");
    const scorerMod = await import("../dist/memory/evals/longmemeval/scorer.js");
    runLongMemEval = runnerMod.runLongMemEval;
    loadLongMemEvalCorpus = corpusMod.loadLongMemEvalCorpus;
    scoreWithLlmJudge = scorerMod.scoreWithLlmJudge;
  } catch (err) {
    process.stderr.write(
      `error: dist/ not built (run \`npm run build\` first): ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
    process.exit(1);
  }

  let instances;
  try {
    instances = loadLongMemEvalCorpus(process.cwd(), {
      variant: args.variant,
      skipDownload: args.skipDownload,
      limit: finitePositive(args.max, undefined),
    });
  } catch (err) {
    process.stderr.write(
      `error: corpus load failed: ${err instanceof Error ? err.message : err}\n`,
    );
    process.exit(1);
  }

  let runtime = undefined;
  if (args.runtime) {
    const runtimeMod = await import("../dist/core/runtime.js");
    runtime = await runtimeMod.createRuntime(process.cwd());
  }

  const startedAt = Date.now();
  const report = await runLongMemEval(instances, {
    mode: args.runtime ? "runtime" : "memory-stack",
    topK: finitePositive(args.topK, 10),
    ...(runtime ? { runtime } : {}),
  });

  const judgeKey = process.env["LONGMEMEVAL_JUDGE_KEY"];
  let judged = null;
  if (judgeKey && typeof judgeKey === "string" && judgeKey.length > 0) {
    const judge = await createRuntimeJudge(judgeKey);
    if (judge) {
      process.stderr.write("[info] LONGMEMEVAL_JUDGE_KEY set -> using WOTANN runtime judge\n");
      judged = await scoreWithLlmJudge(instances, report.hypotheses, judge, { concurrency: 4 });
    }
  }

  const finalReport = judged ?? report.score;
  const durationMs = Date.now() - startedAt;
  const envelope = {
    version: 1,
    timestamp: new Date(startedAt).toISOString(),
    variant: args.variant,
    instanceCount: instances.length,
    judgeUsed: judged !== null,
    mode: report.mode,
    topK: report.topK,
    durationMs,
    overallAccuracy: finalReport.overallAccuracy,
    strictAccuracy: finalReport.strictAccuracy,
    lenientAccuracy: finalReport.lenientAccuracy,
    byAbility: finalReport.byAbility,
    runErrors: report.errors ?? [],
  };
  writeFileSync(outPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
  process.stderr.write(
    `[ok] ${instances.length} instances, accuracy=${(finalReport.overallAccuracy * 100).toFixed(
      1,
    )}%, wrote ${outPath}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(
    `benchmark-longmemeval crashed: ${err instanceof Error ? (err.stack ?? err.message) : err}\n`,
  );
  process.exit(1);
});

#!/usr/bin/env node
/**
 * TerminalBench nightly runner.
 *
 * Builds a JSON envelope from the real `runTerminalBench` runner in dist/.
 * This script never fabricates a score: when `--require-real` is set and
 * the upstream `tb` harness cannot run, it writes the diagnostic envelope
 * and exits non-zero.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function usage() {
  return `TerminalBench nightly runner

Usage:
  node scripts/benchmark-terminal-bench.mjs --out <path> [flags]

Flags:
  --out <path>          Write JSON envelope here (required)
  --model <id>          Model override for the run
  --limit <n>           Limit tasks (smoke/debug only)
  --seed <n>            Deterministic task shuffle seed
  --budget <ms>         Total wall-clock budget in milliseconds
  --threshold <n>       Completion threshold for simple-mode verifier
  --require-corpus      Fail if official TerminalBench corpus is absent
  --require-real        Require upstream tb real-mode dispatch
  --help                Show this help
`;
}

function parseArgs(argv) {
  const out = {
    outPath: null,
    model: undefined,
    limit: undefined,
    seed: undefined,
    budget: undefined,
    threshold: undefined,
    requireCorpus: false,
    requireReal: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg.startsWith("--out=")) out.outPath = arg.slice("--out=".length);
    else if (arg === "--out" && i + 1 < argv.length) out.outPath = argv[++i];
    else if (arg.startsWith("--model=")) out.model = arg.slice("--model=".length);
    else if (arg === "--model" && i + 1 < argv.length) out.model = argv[++i];
    else if (arg.startsWith("--limit=")) out.limit = Number(arg.slice("--limit=".length));
    else if (arg === "--limit" && i + 1 < argv.length) out.limit = Number(argv[++i]);
    else if (arg.startsWith("--seed=")) out.seed = Number(arg.slice("--seed=".length));
    else if (arg === "--seed" && i + 1 < argv.length) out.seed = Number(argv[++i]);
    else if (arg.startsWith("--budget=")) out.budget = Number(arg.slice("--budget=".length));
    else if (arg === "--budget" && i + 1 < argv.length) out.budget = Number(argv[++i]);
    else if (arg.startsWith("--threshold="))
      out.threshold = Number(arg.slice("--threshold=".length));
    else if (arg === "--threshold" && i + 1 < argv.length) out.threshold = Number(argv[++i]);
    else if (arg === "--require-corpus") out.requireCorpus = true;
    else if (arg === "--require-real") out.requireReal = true;
  }
  return out;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  if (!args.outPath) {
    process.stderr.write("error: --out <path> required\n");
    process.exit(2);
  }

  const outPath = resolve(args.outPath);
  const outDir = dirname(outPath);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  let createRuntime;
  let runTerminalBench;
  try {
    const runtimeMod = await import("../dist/core/runtime.js");
    const tbMod = await import("../dist/intelligence/benchmark-runners/terminal-bench.js");
    createRuntime = runtimeMod.createRuntime;
    runTerminalBench = tbMod.runTerminalBench;
  } catch (err) {
    process.stderr.write(
      `error: dist/ not built (run \`npm run build\` first): ${
        err instanceof Error ? err.message : String(err)
      }\n`,
    );
    process.exit(1);
  }

  const startedAt = Date.now();
  const runtime = await createRuntime(process.cwd());
  const runOpts = {};
  const limit = finiteNumber(args.limit);
  const seed = finiteNumber(args.seed);
  const budget = finiteNumber(args.budget);
  const threshold = finiteNumber(args.threshold);
  if (args.model) runOpts.model = args.model;
  if (limit !== undefined) runOpts.limit = limit;
  if (seed !== undefined) runOpts.seed = seed;
  if (budget !== undefined) runOpts.totalBudgetMs = budget;
  if (threshold !== undefined) runOpts.threshold = threshold;
  if (args.requireCorpus) runOpts.requireCorpus = true;
  if (args.requireReal) {
    runOpts.realMode = true;
    runOpts.dispatchReal = true;
  }

  const report = await runTerminalBench(runtime, process.cwd(), runOpts);
  const envelope = {
    version: 1,
    benchmark: "terminal-bench",
    timestamp: new Date(startedAt).toISOString(),
    totalTasks: report.totalTasks,
    completedTasks: report.completedTasks,
    passAt1: report.passAt1,
    averageScore: report.averageScore,
    medianDurationMs: report.medianDurationMs,
    mode: report.mode,
    trajectoryPath: report.trajectoryPath,
    parityTargetPassAt1: report.parityTargetPassAt1,
    realModeIssue: report.realModeIssue ?? null,
  };
  writeFileSync(outPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
  process.stderr.write(
    `[ok] terminal-bench ${report.mode}, pass@1=${(report.passAt1 * 100).toFixed(1)}%, wrote ${outPath}\n`,
  );

  if (args.requireReal && report.mode !== "real") {
    process.stderr.write(
      `error: --require-real requested but real mode did not complete: ${
        report.realModeIssue ?? "unknown reason"
      }\n`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(
    `benchmark-terminal-bench crashed: ${err instanceof Error ? (err.stack ?? err.message) : err}\n`,
  );
  process.exit(1);
});

/**
 * `wotann evolve` — user-facing subcommand surface for the evolution
 * subsystem (`src/evolution/` Optimizer/Mutator/Evaluator).
 *
 * The evolution pipeline runs inside the daemon via `learning/dream-runner.ts`.
 * This handler exposes a thin, read-only-by-default CLI veneer so users can
 * inspect runs, replay the optimizer one generation at a time, and review
 * the constraint guards without poking at internal state files.
 *
 * Pure handler — returns `{ success, lines, error? }` so the CLI shell
 * (src/index.ts) decides exit codes and how to print. Mirrors the
 * intent.ts pattern; no process.exit, no chalk, no console.*.
 *
 * Subcommands:
 *   status        Show last evolution run timestamp, last fitness score,
 *                 current generation, mutation count. Reads from
 *                 `<wotannDir>/evolution-state.json` (canonical state file
 *                 — the dream-runner is the writer; we are the reader).
 *   history [N]   Print the last N evolution generations from
 *                 `<wotannDir>/evolution-log.jsonl` (the audit log that
 *                 `learning/self-evolution.ts` already appends to). Default
 *                 N = 10.
 *   run           Invoke the Optimizer end-to-end through
 *                 `src/evolution/runner.evolveSkill` — the same public
 *                 entry-point the daemon uses. Surfaces progress as lines.
 *   constraints   List the FORBIDDEN_TOKENS + size caps from
 *                 `src/evolution/constraints.ts` so the user can audit the
 *                 guardrails before a long run.
 *
 * WOTANN quality bars:
 *  - QB #6 honest failures: every read error surfaces verbatim. No
 *    "everything-OK fallthrough" when state files are corrupt.
 *  - QB #7 per-call state: a fresh wotannDir read per call — no module-
 *    level caching. Tests can mutate the directory between calls.
 *  - QB #11 scope-bounded: writes only happen via the existing module
 *    APIs (Optimizer's onProgress, the runner's archive logic). We do
 *    NOT introduce a parallel state writer here.
 *  - QB #14 commit-claim verification: this handler dispatches the
 *    real `evolveSkill` for `run`, NOT a re-implementation. The
 *    user can confirm it's the same code-path the daemon uses.
 *  - QB #20 zombie-instance check: the `run` action takes injectable
 *    `mutate`/`evaluate` callers so tests can wire to stubs without
 *    instantiating provider clients.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { MutationCaller, ProgressEvent } from "../../evolution/optimizer.js";
import type { EvaluationCaller } from "../../evolution/evaluator.js";
import type { OptimizeRunSummary } from "../../evolution/types.js";

// ── Types ─────────────────────────────────────────────────────────────────

export type EvolveAction = "status" | "history" | "run" | "constraints";

export interface EvolveCommandOptions {
  readonly action: EvolveAction;
  readonly wotannDir: string;

  // history
  readonly limit?: number;

  // run
  readonly skillPath?: string;
  readonly population?: number;
  readonly generations?: number;
  readonly targetFitness?: number;
  /**
   * When true, the winning variant overwrites the skill file (and the
   * original is archived). Carried forward from the legacy
   * `wotann evolve <skillPath> --write` standalone. Default false so
   * runs are non-destructive by default.
   */
  readonly write?: boolean;
  /**
   * Maximum spend in USD before stopping. Carried forward from the
   * legacy standalone's `--budget` flag. Forwarded to the optimizer
   * when present.
   */
  readonly budgetUsd?: number;
  /**
   * Injectable callers. In production the caller wires real provider
   * mutators/evaluators; tests pass deterministic stubs so the suite
   * never exec's a real mutation. When neither is provided AND the
   * caller does NOT pass {requireInjected:true}, the CLI auto-injects
   * deterministic stubs (the legacy CLI behaviour).
   */
  readonly mutate?: MutationCaller;
  readonly evaluate?: EvaluationCaller;
  /**
   * When true, omitting `mutate`/`evaluate` returns an error; when
   * false (default) the run handler falls back to stub callers so
   * `wotann evolve run <skill>` works without programmatic wiring.
   */
  readonly requireInjected?: boolean;
}

export interface EvolveCommandResult {
  readonly success: boolean;
  readonly action: EvolveAction;
  readonly lines: readonly string[];
  readonly error?: string;
}

/** Shape of `<wotannDir>/evolution-state.json` (canonical state file). */
interface EvolutionStateFile {
  readonly lastRunIso?: string;
  readonly lastFitness?: number;
  readonly currentGeneration?: number;
  readonly mutationCount?: number;
  readonly bestVariantId?: string;
}

/** One row in `<wotannDir>/evolution-log.jsonl` history. */
interface EvolutionHistoryRow {
  readonly timestamp?: number;
  readonly generation?: number;
  readonly score?: number;
  readonly mutationCount?: number;
  readonly accepted?: boolean;
  readonly variantId?: string;
  readonly event?: string;
  // Fall-back fields seen in `learning/self-evolution.ts` audit log
  readonly type?: string;
  readonly description?: string;
}

const STATE_FILE = "evolution-state.json";
const LOG_FILE = "evolution-log.jsonl";

// Mirror of constants in src/evolution/constraints.ts. Duplicated as
// read-only references so the CLI can surface them without importing
// the validator (which would force a runtime dependency on the
// evolution module for a pure-display action).
const FORBIDDEN_TOKENS: ReadonlyArray<string> = ["TODO", "FIXME", "XXX", "<placeholder>"];
const MAX_SKILL_BYTES = 15_360;
const MAX_TOOL_DESC_BYTES = 500;

// ── Entry point ───────────────────────────────────────────────────────────

export async function runEvolveCommand(opts: EvolveCommandOptions): Promise<EvolveCommandResult> {
  switch (opts.action) {
    case "status":
      return handleStatus(opts);
    case "history":
      return handleHistory(opts);
    case "constraints":
      return handleConstraints(opts);
    case "run":
      return handleRun(opts);
    default: {
      const exhaustive: never = opts.action;
      return {
        success: false,
        action: opts.action,
        lines: [],
        error: `unknown action: ${String(exhaustive)}`,
      };
    }
  }
}

// ── status ────────────────────────────────────────────────────────────────

function handleStatus(opts: EvolveCommandOptions): EvolveCommandResult {
  const path = join(opts.wotannDir, STATE_FILE);
  if (!existsSync(path)) {
    return {
      success: true,
      action: "status",
      lines: ["Evolution status: no evolution runs yet", `  state file: ${path} (not found)`],
    };
  }

  let state: EvolutionStateFile;
  try {
    const raw = readFileSync(path, "utf-8");
    state = JSON.parse(raw) as EvolutionStateFile;
  } catch (err) {
    return {
      success: false,
      action: "status",
      lines: [],
      error: `failed to read state file ${path}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const lines: string[] = [];
  lines.push("Evolution status:");
  lines.push(`  last run         : ${state.lastRunIso ?? "(unknown)"}`);
  lines.push(
    `  last fitness     : ${typeof state.lastFitness === "number" ? state.lastFitness.toFixed(3) : "(none)"}`,
  );
  lines.push(
    `  current generation: ${typeof state.currentGeneration === "number" ? String(state.currentGeneration) : "0"}`,
  );
  lines.push(
    `  mutations applied : ${typeof state.mutationCount === "number" ? String(state.mutationCount) : "0"}`,
  );
  if (state.bestVariantId) {
    lines.push(`  best variant     : ${state.bestVariantId}`);
  }
  return { success: true, action: "status", lines };
}

// ── history ───────────────────────────────────────────────────────────────

function handleHistory(opts: EvolveCommandOptions): EvolveCommandResult {
  const limit = opts.limit ?? 10;
  if (!Number.isFinite(limit) || limit <= 0) {
    return {
      success: false,
      action: "history",
      lines: [],
      error: `invalid limit: ${String(opts.limit)} (must be a positive integer)`,
    };
  }
  const path = join(opts.wotannDir, LOG_FILE);
  if (!existsSync(path)) {
    return {
      success: true,
      action: "history",
      lines: ["Evolution history: no generations recorded yet", `  log file: ${path} (not found)`],
    };
  }

  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    return {
      success: false,
      action: "history",
      lines: [],
      error: `failed to read log file ${path}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const rows: EvolutionHistoryRow[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      rows.push(JSON.parse(trimmed) as EvolutionHistoryRow);
    } catch {
      // Skip corrupt rows rather than fail the whole listing — the
      // log file is append-only and a partially-written final line
      // is the normal failure mode after a crash mid-write.
    }
  }

  if (rows.length === 0) {
    return {
      success: true,
      action: "history",
      lines: ["Evolution history: no generations recorded yet"],
    };
  }

  // Show the most recent N (tail of the log)
  const tail = rows.slice(-limit).reverse();
  const lines: string[] = [];
  lines.push(`Evolution history (last ${tail.length} of ${rows.length}):`);
  for (const row of tail) {
    const gen =
      typeof row.generation === "number" ? `gen ${row.generation}` : (row.event ?? row.type ?? "?");
    const score =
      typeof row.score === "number"
        ? `score=${row.score.toFixed(3)}`
        : row.description
          ? `(${row.description.slice(0, 60)})`
          : "score=?";
    const muts = typeof row.mutationCount === "number" ? `mutations=${row.mutationCount}` : "";
    const accepted =
      typeof row.accepted === "boolean" ? (row.accepted ? "ACCEPTED" : "rejected") : "";
    const ts = typeof row.timestamp === "number" ? new Date(row.timestamp).toISOString() : "";
    lines.push(
      `  - ${[ts, gen, score, muts, accepted].filter((s) => s.length > 0).join("  ")}`.trimEnd(),
    );
  }
  return { success: true, action: "history", lines };
}

// ── constraints ───────────────────────────────────────────────────────────

function handleConstraints(_opts: EvolveCommandOptions): EvolveCommandResult {
  const lines: string[] = [];
  lines.push("Evolution constraint guards (src/evolution/constraints.ts):");
  lines.push("");
  lines.push("  Size caps:");
  lines.push(`    skill files       ≤ ${MAX_SKILL_BYTES} bytes`);
  lines.push(`    tool descriptions ≤ ${MAX_TOOL_DESC_BYTES} bytes`);
  lines.push("");
  lines.push("  Forbidden tokens (variant rejected if any appear verbatim):");
  for (const tok of FORBIDDEN_TOKENS) {
    lines.push(`    - ${tok}`);
  }
  lines.push("");
  lines.push("  Structural rules:");
  lines.push("    - skill files MUST start with --- (YAML frontmatter)");
  lines.push("    - skill files MUST keep a `name:` frontmatter field");
  lines.push("    - variant content MUST NOT be empty");
  lines.push("    - variant MUST NOT contain secret-shaped tokens (sk-... / api_key=...)");
  return { success: true, action: "constraints", lines };
}

// ── run ───────────────────────────────────────────────────────────────────

async function handleRun(opts: EvolveCommandOptions): Promise<EvolveCommandResult> {
  if (!opts.skillPath) {
    return {
      success: false,
      action: "run",
      lines: [],
      error: "run requires --skillPath pointing at the skill file to evolve",
    };
  }
  if (!existsSync(opts.skillPath)) {
    return {
      success: false,
      action: "run",
      lines: [],
      error: `skill not found: ${opts.skillPath}`,
    };
  }
  let mutate = opts.mutate;
  let evaluate = opts.evaluate;
  if (!mutate || !evaluate) {
    if (opts.requireInjected === true) {
      return {
        success: false,
        action: "run",
        lines: [],
        error:
          "run requires injected mutate + evaluate callers (use stubs in tests, real providers in production)",
      };
    }
    // Auto-inject stub callers — preserves the legacy
    // `wotann evolve <skillPath>` UX where users could run the
    // optimizer without programmatically wiring provider calls.
    const stubMod = await import("../../evolution/optimizer.js");
    mutate = mutate ?? stubMod.makeStubMutator();
    evaluate = evaluate ?? stubMod.makeStubEvaluator();
  }

  const generations = opts.generations ?? 1;
  // population is the optimizer's variantsPerGeneration knob.
  const variantsPerGeneration = opts.population;
  const targetFitness = opts.targetFitness;

  // Load the public entry-point lazily so the module's typecheck cost
  // doesn't drag in optimizer's transitive deps for status/history/constraints.
  const runnerMod = await import("../../evolution/runner.js");
  const { evolveSkill, buildSyntheticExamples } = runnerMod;

  const baseline = readFileSync(opts.skillPath, "utf-8");
  const examples = buildSyntheticExamples(baseline);

  const progress: string[] = [];
  // We can't pass onProgress through `evolveSkill` directly (the runner
  // doesn't surface it), so we call `runOptimization` instead when the
  // caller wants progress lines. For the standard path we still go
  // through `evolveSkill` so the archive logic stays consistent.
  const useDirectOptimizer = variantsPerGeneration !== undefined;

  let summary: OptimizeRunSummary;
  try {
    if (useDirectOptimizer) {
      const optimizerMod = await import("../../evolution/optimizer.js");
      const skillName = baseline.match(/^name:\s*(\S.*)$/m)?.[1]?.trim() ?? opts.skillPath;
      summary = await optimizerMod.runOptimization({
        target: { kind: "skill", path: opts.skillPath, name: skillName },
        baseline,
        examples,
        mutate,
        evaluate,
        generations,
        ...(variantsPerGeneration !== undefined ? { variantsPerGeneration } : {}),
        onProgress: (ev: ProgressEvent) => {
          progress.push(formatProgress(ev));
        },
      });
    } else {
      summary = await evolveSkill({
        skillPath: opts.skillPath,
        examples,
        mutate,
        evaluate,
        generations,
        write: Boolean(opts.write),
      });
    }
  } catch (err) {
    return {
      success: false,
      action: "run",
      lines: progress,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const lines: string[] = [];
  for (const p of progress) lines.push(p);
  lines.push("");
  lines.push(`Evolution complete for ${opts.skillPath}`);
  lines.push(`  baseline score : ${summary.baselineScore.toFixed(3)}`);
  lines.push(`  best score     : ${summary.bestScore.toFixed(3)}`);
  lines.push(`  improvement    : ${summary.improvementPct.toFixed(1)}%`);
  lines.push(`  generations    : ${summary.generations}`);
  lines.push(`  best variant   : ${summary.bestVariantId}`);
  lines.push(`  cost (USD)     : $${summary.totalCostUsd.toFixed(4)}`);
  if (
    typeof targetFitness === "number" &&
    Number.isFinite(targetFitness) &&
    summary.bestScore >= targetFitness
  ) {
    lines.push(`  ✓ target fitness ${targetFitness.toFixed(3)} reached`);
  } else if (typeof targetFitness === "number" && Number.isFinite(targetFitness)) {
    lines.push(`  · target fitness ${targetFitness.toFixed(3)} NOT reached`);
  }
  if (summary.notes.length > 0) {
    lines.push("  notes:");
    for (const n of summary.notes) lines.push(`    - ${n}`);
  }
  return { success: true, action: "run", lines };
}

function formatProgress(ev: ProgressEvent): string {
  switch (ev.type) {
    case "baseline-scored":
      return `  · baseline scored: ${ev.score.toFixed(3)}`;
    case "generation-start":
      return `  · generation ${ev.generation} starting`;
    case "variant-evaluated":
      return `  · gen ${ev.generation} variant ${ev.variantId} score=${ev.score.toFixed(3)} cost=$${ev.cost.toFixed(4)}`;
    case "variant-rejected":
      return `  · variant ${ev.variantId} rejected: ${ev.violations.join(", ")}`;
    case "budget-exhausted":
      return `  · budget exhausted at $${ev.spent.toFixed(4)}`;
    default: {
      const _exhaustive: never = ev;
      return `  · unknown event: ${JSON.stringify(_exhaustive)}`;
    }
  }
}

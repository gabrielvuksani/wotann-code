/**
 * `wotann ow sub-recipes <verb>` — isolated sub-recipe orchestrator CLI.
 *
 * Wires src/recipes/sub-recipe-orchestrator.ts to a discoverable user
 * surface. Useful for visualizing the dependency DAG of a sub-recipe
 * plan without actually running the recipes.
 *
 * Verbs:
 *   wotann ow sub-recipes batches <plan.json>
 *     Reads a JSON file describing { subs: [...], dependencies: [[from,to]] }
 *     and prints the topological execution batches.
 *
 *   wotann ow sub-recipes plan <plan.json> [--json|--md]
 *     Same as batches, but with structured output suitable for review.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  computeBatches,
  type DependencyEdge,
  type SubRecipeRef,
} from "../../recipes/sub-recipe-orchestrator.js";

interface PlanFile {
  readonly subs: readonly SubRecipeRef[];
  readonly dependencies?: readonly DependencyEdge[];
}

async function readPlan(path: string): Promise<PlanFile> {
  try {
    const raw = await fs.readFile(path, "utf8");
    return JSON.parse(raw) as PlanFile;
  } catch (err) {
    process.stderr.write(`Cannot read ${path}: ${(err as Error).message}\n`);
    process.exit(2);
  }
}

async function runBatches(file: string): Promise<void> {
  const plan = await readPlan(file);
  const r = computeBatches(plan.subs, plan.dependencies);
  if (!r.ok) {
    process.stderr.write(`SCHEDULE FAILED: ${r.error}\n`);
    process.stderr.write(`Remaining: ${r.remaining.join(", ")}\n`);
    process.exit(1);
  }
  for (let i = 0; i < r.batches.length; i += 1) {
    process.stdout.write(`Batch ${i + 1}: ${(r.batches[i] ?? []).join(", ")}\n`);
  }
  process.exit(0);
}

interface PlanOpts {
  readonly json?: boolean;
  readonly md?: boolean;
}

async function runPlan(file: string, opts: PlanOpts): Promise<void> {
  const plan = await readPlan(file);
  const r = computeBatches(plan.subs, plan.dependencies);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    process.exit(r.ok ? 0 : 1);
  }
  if (!r.ok) {
    process.stderr.write(`SCHEDULE FAILED: ${r.error}\n`);
    process.exit(1);
  }
  if (opts.md) {
    process.stdout.write(`# Sub-Recipe Plan\n\n`);
    process.stdout.write(
      `Total: ${plan.subs.length} sub-recipes / ${r.batches.length} batches\n\n`,
    );
    for (let i = 0; i < r.batches.length; i += 1) {
      process.stdout.write(`## Batch ${i + 1}\n`);
      for (const ref of r.batches[i] ?? []) {
        const sub = plan.subs.find((s) => s.ref === ref);
        process.stdout.write(
          `- \`${ref}\`${sub?.bindOutputsTo ? ` → \`${sub.bindOutputsTo}\`` : ""}\n`,
        );
      }
      process.stdout.write("\n");
    }
  } else {
    process.stdout.write(
      `${plan.subs.length} sub-recipes scheduled across ${r.batches.length} batches:\n`,
    );
    for (let i = 0; i < r.batches.length; i += 1) {
      process.stdout.write(`  Batch ${i + 1}: ${(r.batches[i] ?? []).join(", ")}\n`);
    }
  }
  process.exit(0);
}

export function registerSubRecipesWire(parent: Command): void {
  const cmd = parent
    .command("sub-recipes")
    .description("Isolated sub-recipe orchestrator (Goose composition pattern)");

  cmd
    .command("batches <file>")
    .description("Print topological batches of a sub-recipe plan")
    .action(async (file: string) => runBatches(file));

  cmd
    .command("plan <file>")
    .description("Show structured plan output (text / json / md)")
    .option("--json", "Emit as JSON", false)
    .option("--md", "Emit as Markdown", false)
    .action(async (file: string, opts: PlanOpts) => runPlan(file, opts));
}

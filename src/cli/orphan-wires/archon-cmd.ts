/**
 * `wotann ow archon <verb>` — surfaces the Archon YAML recipe loader
 * (src/orchestration/archon-workflow-loader.ts) and the bundled recipe
 * catalog under src/recipes/archon-yaml/.
 *
 * Verbs: list | describe <name> | validate <path>. Read-only — never
 * executes a recipe (the runner lives in src/orchestration/dag-runner.ts).
 */

import type { Command } from "commander";
import { readdirSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { loadArchonWorkflow } from "../../orchestration/archon-workflow-loader.js";

const RECIPE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../recipes/archon-yaml");

export function registerArchonWire(parent: Command): void {
  const cmd = parent.command("archon").description("Archon-style YAML workflow recipes");
  cmd
    .command("list")
    .description("List bundled archon recipes")
    .option("--json", "Emit as JSON", false)
    .action(async (opts: { json?: boolean }) => {
      const files = readdirSync(RECIPE_DIR).filter((f) => /\.ya?ml$/.test(f));
      const out: Array<{ name: string; file: string; steps: number; error?: string }> = [];
      for (const f of files.sort()) {
        const r = await loadArchonWorkflow(join(RECIPE_DIR, f));
        if (r.ok) out.push({ name: r.workflow.name, file: f, steps: r.workflow.steps.length });
        else out.push({ name: basename(f, ".yaml"), file: f, steps: 0, error: r.error });
      }
      if (opts.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      else {
        process.stdout.write(`Archon recipes (${out.length}):\n`);
        for (const e of out) {
          const tag = e.error ? `ERROR: ${e.error}` : `${e.steps} steps`;
          process.stdout.write(`  - ${e.name} (${e.file}) — ${tag}\n`);
        }
      }
      process.exit(0);
    });
  cmd
    .command("describe <name>")
    .description("Pretty-print a bundled recipe's steps")
    .action(async (name: string) => {
      const r = await loadArchonWorkflow(join(RECIPE_DIR, `${name}.yaml`));
      if (!r.ok) {
        process.stderr.write(`archon describe failed: ${r.error}\n`);
        process.exit(1);
        return;
      }
      const wf = r.workflow;
      process.stdout.write(
        `# ${wf.name}\n${wf.description ?? ""}\n\nSteps (${wf.steps.length}):\n`,
      );
      for (const s of wf.steps) {
        const deps = s.dependsOn?.length ? ` ← [${s.dependsOn.join(", ")}]` : "";
        process.stdout.write(`  - ${s.name} [${s.type}]${deps}\n`);
      }
      process.exit(0);
    });
  cmd
    .command("validate <path>")
    .description("Validate a custom archon YAML file")
    .option("--json", "Emit as JSON", false)
    .action(async (path: string, opts: { json?: boolean }) => {
      const r = await loadArchonWorkflow(resolve(path));
      if (opts.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      else if (r.ok)
        process.stdout.write(`OK: ${r.workflow.name} (${r.workflow.steps.length} steps)\n`);
      else process.stderr.write(`INVALID: ${r.error}\n`);
      process.exit(r.ok ? 0 : 1);
    });
}

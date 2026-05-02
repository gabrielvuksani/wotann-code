/**
 * `wotann ow multitask <prompt> --count=N` — drives planMultitask
 * (Cursor /multitask fan-out planner from src/cli/commands/multitask.ts).
 * Honest stub: emits the variation plan; does NOT execute worktrees.
 */

import type { Command } from "commander";
import { planMultitask } from "../commands/multitask.js";

export function registerMultitaskWire(parent: Command): void {
  parent
    .command("multitask <prompt>")
    .description("Plan N variations of a prompt (Cursor /multitask data-shape; does not execute)")
    .option("--count <n>", "Number of variations to produce", "3")
    .option("--json", "Emit the plan as JSON", false)
    .action((prompt: string, opts: { count?: string; json?: boolean }) => {
      const parsed = Number.parseInt(opts.count ?? "3", 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        process.stderr.write(
          `ow multitask: --count must be a positive integer (got ${opts.count})\n`,
        );
        process.exit(1);
        return;
      }
      try {
        const plan = planMultitask(prompt, parsed);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
        } else {
          process.stdout.write(`Plan for: ${plan.basePrompt}\n`);
          process.stdout.write(`Variations (${plan.count}):\n`);
          for (const v of plan.variations) {
            process.stdout.write(`  [${v.strategy}] branch=${v.suggestedBranchName}\n`);
            process.stdout.write(`    prompt: ${v.prompt.slice(0, 120)}\n`);
          }
          process.stdout.write(`\nNext step: ${plan.nextStepHint}\n`);
        }
        process.exit(0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`ow multitask failed: ${msg}\n`);
        process.exit(1);
      }
    });
}

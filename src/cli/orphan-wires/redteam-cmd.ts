/**
 * `wotann ow redteam list` — lists every built-in redteam plugin
 * (promptfoo port from src/intelligence/eval-frameworks/redteam.ts).
 */

import type { Command } from "commander";
import { ALL_PLUGINS } from "../../intelligence/eval-frameworks/redteam.js";

export function registerRedteamWire(parent: Command): void {
  const cmd = parent.command("redteam").description("Browse promptfoo-style redteam plugins");
  cmd
    .command("list")
    .description("List every built-in redteam plugin")
    .option("--json", "Emit as JSON", false)
    .action((opts: { json?: boolean }) => {
      const summary = ALL_PLUGINS.map((p) => ({ category: p.category }));
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      } else {
        process.stdout.write(`Redteam plugins (${summary.length}):\n`);
        for (const p of summary) {
          process.stdout.write(`  - ${p.category}\n`);
        }
      }
      process.exit(0);
    });
}

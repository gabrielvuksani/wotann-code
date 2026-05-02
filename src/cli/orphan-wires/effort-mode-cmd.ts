/**
 * `wotann ow effort <mode>` — drives resolveEffortMode (Replit Agent 3 port).
 * Prints the resolved effort config (model, retries, parallelism, budget,
 * cost cap) for the named mode.
 */

import type { Command } from "commander";
import { resolveEffortMode, type EffortMode } from "../../core/effort-mode.js";

const VALID_MODES: ReadonlySet<string> = new Set<EffortMode>(["eco", "power", "turbo"]);

function isMode(s: string): s is EffortMode {
  return VALID_MODES.has(s);
}

export function registerEffortModeWire(parent: Command): void {
  parent
    .command("effort <mode>")
    .description("Resolve a Replit-style effort preset (eco | power | turbo)")
    .option("--available <providers...>", "Available provider:model strings (defaults to empty)")
    .option("--json", "Emit the config as JSON", false)
    .action((mode: string, opts: { available?: string[]; json?: boolean }) => {
      if (!isMode(mode)) {
        process.stderr.write(`ow effort: unknown mode '${mode}' (expected eco | power | turbo)\n`);
        process.exit(1);
        return;
      }
      const available = Array.isArray(opts.available) ? opts.available : [];
      const config = resolveEffortMode(mode, available);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
      } else {
        process.stdout.write(`Effort mode: ${config.mode}\n`);
        process.stdout.write(`  model:          ${config.model}\n`);
        process.stdout.write(`  maxRetries:     ${config.maxRetries}\n`);
        process.stdout.write(`  parallelism:    ${config.parallelism}\n`);
        process.stdout.write(`  contextBudget:  ${config.contextBudget}\n`);
        const cap = config.costCap < 0 ? "uncapped" : `$${config.costCap.toFixed(2)}`;
        process.stdout.write(`  costCap:        ${cap}\n`);
      }
      process.exit(0);
    });
}

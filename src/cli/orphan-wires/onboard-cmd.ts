/**
 * `wotann ow onboard` — drives buildOnboardTour + renderOnboardTour
 * (Continue.dev-style onboarding tour from src/cli/commands/onboard.ts).
 *
 * Reads the cwd via node:fs and prints the rendered tour to stdout.
 */

import type { Command } from "commander";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { buildOnboardTour, renderOnboardTour, type OnboardFs } from "../commands/onboard.js";

/** Adapter from `node:fs` to the OnboardFs interface (sync, best-effort). */
function realFs(): OnboardFs {
  return {
    readDir(path) {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    },
    readFile(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    exists(path) {
      try {
        return existsSync(path);
      } catch {
        return false;
      }
    },
  };
}

export function registerOnboardWire(parent: Command): void {
  parent
    .command("onboard")
    .description("Build a Continue.dev-style onboarding tour of the current directory")
    .option("--cwd <path>", "Directory to tour (defaults to process.cwd())")
    .option("--max-readme <chars>", "Cap README excerpt at N characters", "1000")
    .action((opts: { cwd?: string; maxReadme?: string }) => {
      const cwd = opts.cwd ?? process.cwd();
      const cap = Number.parseInt(opts.maxReadme ?? "1000", 10);
      const maxReadmeChars = Number.isFinite(cap) && cap > 0 ? cap : 1_000;
      try {
        const tour = buildOnboardTour({ cwd, fs: realFs(), maxReadmeChars });
        process.stdout.write(`${renderOnboardTour(tour)}\n`);
        process.exit(0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`ow onboard failed: ${msg}\n`);
        process.exit(1);
      }
    });
}

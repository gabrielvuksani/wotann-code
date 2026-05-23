/**
 * `wotann ow cli-anything generate <root> --out-dir <dir>` — drives
 * src/skills/cli-anything.ts.
 *
 * Reads a JS/TS project's package.json and emits the full 7-phase CLI
 * harness: implementation, test plan, tests, docs, and publish patch.
 *
 * Pattern matches src/cli/orphan-wires/proof-of-work-cmd.ts: thin
 * Commander wrapper, calls the public skill API, prints success/error
 * to stdout, exits with appropriate code.
 */

import type { Command } from "commander";
import { writeGeneratedCliHarness } from "../../skills/cli-anything.js";

interface GenerateOpts {
  readonly outDir: string;
  readonly name?: string;
}

export function registerCliAnythingWire(parent: Command): void {
  const cmd = parent
    .command("cli-anything")
    .description(
      "Generate a 7-phase Commander-based CLI harness from any JS/TS project",
    );

  cmd
    .command("generate <project-root>")
    .description("Generate a complete CLI harness by introspecting the project at <project-root>")
    .requiredOption("--out-dir <dir>", "Output directory for generated CLI harness artifacts")
    .option("--name <cli-name>", "Override the CLI name (defaults to package.json name)")
    .action((projectRoot: string, opts: GenerateOpts) => {
      const result = writeGeneratedCliHarness({
        projectRoot,
        outputDir: opts.outDir,
        ...(opts.name !== undefined ? { cliName: opts.name } : {}),
      });

      if (!result.ok) {
        process.stderr.write(`[cli-anything] error: ${result.error}\n`);
        process.exit(1);
      }
      process.stdout.write(`[cli-anything] wrote ${result.files.length} harness files\n`);
      for (const file of result.files) {
        process.stdout.write(`  ${file}\n`);
      }
      process.exit(0);
    });
}

/**
 * `wotann ow cli-anything generate <root> --out <path>` — drives
 * src/skills/cli-anything.ts. Round 63 scaffold-only port of HKUDS/CLI-Anything.
 *
 * Reads a JS/TS project's package.json, lists its npm scripts, and emits
 * a Commander-based CLI scaffold that maps each script to a subcommand.
 * The original CLI-Anything is a 7-phase pipeline (analysis → design →
 * impl → tests → docs → publish); this is the analysis+emit slice that
 * gives ~80% of the value with ~5% of the surface area.
 *
 * Pattern matches src/cli/orphan-wires/proof-of-work-cmd.ts: thin
 * Commander wrapper, calls the public skill API, prints success/error
 * to stdout, exits with appropriate code.
 */

import type { Command } from "commander";
import { writeScaffold } from "../../skills/cli-anything.js";

interface GenerateOpts {
  readonly out: string;
  readonly name?: string;
}

export function registerCliAnythingWire(parent: Command): void {
  const cmd = parent
    .command("cli-anything")
    .description(
      "Scaffold a Commander-based CLI from any JS/TS project's package.json scripts (HKUDS/CLI-Anything port)",
    );

  cmd
    .command("generate <project-root>")
    .description("Generate a CLI scaffold by introspecting the project at <project-root>")
    .requiredOption("--out <path>", "Output path for the generated CLI source file")
    .option("--name <cli-name>", "Override the CLI name (defaults to package.json name)")
    .action((projectRoot: string, opts: GenerateOpts) => {
      const result = writeScaffold({
        projectRoot,
        outputPath: opts.out,
        ...(opts.name !== undefined ? { cliName: opts.name } : {}),
      });

      if (!result.ok) {
        process.stderr.write(`[cli-anything] error: ${result.error}\n`);
        process.exit(1);
      }
      process.stdout.write(`[cli-anything] wrote scaffold → ${result.path}\n`);
      process.exit(0);
    });
}

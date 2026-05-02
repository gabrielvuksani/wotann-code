/**
 * `wotann ow prompts files` — drives loadPromptRegistry (Continue.dev port).
 * Scans `~/.wotann/prompts/` (or --dir) and lists every registered prompt file.
 */

import type { Command } from "commander";
import { readdirSync, readFileSync } from "node:fs";
import { loadPromptRegistry, type PromptFileFs } from "../../skills/prompt-file-loader.js";
import { resolveWotannHomeSubdir } from "../../utils/wotann-home.js";

function realFs(): PromptFileFs {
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
  };
}

export function registerPromptFilesWire(parent: Command): void {
  // Reuse the `prompts` parent that prompt-corpus-cmd creates. Commander
  // returns the existing command if the name already exists at this level.
  const cmd = parent.commands.find((c) => c.name() === "prompts") ?? parent.command("prompts");
  cmd
    .command("files")
    .description("List prompt files registered in ~/.wotann/prompts (Continue.dev-style)")
    .option("--dir <path>", "Override the prompts directory")
    .option("--json", "Emit the registry as JSON", false)
    .action((opts: { dir?: string; json?: boolean }) => {
      const dir = opts.dir ?? resolveWotannHomeSubdir("prompts");
      const registry = loadPromptRegistry(dir, realFs());
      if (opts.json) {
        const flat = registry.files.map((f) => ({
          name: f.name,
          description: f.description,
          source: f.source,
        }));
        process.stdout.write(`${JSON.stringify(flat, null, 2)}\n`);
      } else {
        process.stdout.write(`Prompt files in ${dir} (${registry.files.length})\n`);
        for (const f of registry.files) {
          process.stdout.write(`  /${f.name} — ${f.description}\n`);
          process.stdout.write(`    source: ${f.source}\n`);
        }
      }
      process.exit(0);
    });
}

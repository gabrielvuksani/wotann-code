/**
 * `wotann ow prompts list` — drives prompt-corpus list.
 * Lists every entry in the curated AI-tools system-prompts index.
 */

import type { Command } from "commander";
import { getCorpus, entryUrl, upstreamUrl } from "../../intelligence/prompt-corpus.js";

export function registerPromptCorpusWire(parent: Command): void {
  const cmd = parent
    .command("prompts")
    .description("Browse curated reference prompts and registered prompt files");
  cmd
    .command("list")
    .description("List every entry in the prompt-corpus index (vendored URLs only)")
    .option("--json", "Emit as JSON", false)
    .option("--category <cat>", "Filter by category")
    .action((opts: { json?: boolean; category?: string }) => {
      const corpus = getCorpus();
      const filtered = opts.category ? corpus.filter((e) => e.category === opts.category) : corpus;
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(filtered, null, 2)}\n`);
        process.exit(0);
        return;
      }
      process.stdout.write(
        `Prompt corpus (${filtered.length} entries) — upstream: ${upstreamUrl()}\n\n`,
      );
      for (const e of filtered) {
        process.stdout.write(`  [${e.category}] ${e.tool} (${e.vendor})\n`);
        process.stdout.write(`    ${e.note}\n`);
        process.stdout.write(`    -> ${entryUrl(e)}\n\n`);
      }
      process.exit(0);
    });
}

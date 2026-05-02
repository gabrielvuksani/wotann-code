/**
 * `wotann ow markitdown <file>` — drives convertToMarkdown
 * (Microsoft markitdown bridge from src/tools/markitdown-bridge.ts).
 *
 * Distinct from `wotann tools markitdown <file>` (the existing wire);
 * this entry exposes the same module under the unified ow namespace.
 */

import type { Command } from "commander";
import { convertToMarkdown } from "../../tools/markitdown-bridge.js";

type AudioProvider = "deepgram" | "openai" | "auto";

function asAudioProvider(s: string | undefined): AudioProvider {
  return s === "deepgram" || s === "openai" ? s : "auto";
}

export function registerMarkitdownWire(parent: Command): void {
  parent
    .command("markitdown <file>")
    .description("Convert a file (pdf/docx/xlsx/pptx/image/audio/text) to markdown")
    .option("--max-chars <n>", "Soft cap on extracted text length", "100000")
    .option(
      "--audio-provider <name>",
      "Audio transcription provider: deepgram | openai | auto",
      "auto",
    )
    .option("--json", "Emit result as JSON", false)
    .action(
      async (file: string, opts: { maxChars?: string; audioProvider?: string; json?: boolean }) => {
        const parsed = Number.parseInt(opts.maxChars ?? "100000", 10);
        const maxChars = Number.isFinite(parsed) && parsed > 0 ? parsed : 100_000;
        const result = await convertToMarkdown(file, {
          maxChars,
          audioProvider: asAudioProvider(opts.audioProvider),
        });
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          process.exit(result.ok ? 0 : 1);
          return;
        }
        if (!result.ok) {
          process.stderr.write(`markitdown failed (${result.kind}): ${result.error}\n`);
          if (result.hint) process.stderr.write(`hint: ${result.hint}\n`);
          process.exit(1);
          return;
        }
        process.stdout.write(result.markdown);
        if (!result.markdown.endsWith("\n")) process.stdout.write("\n");
        process.exit(0);
      },
    );
}

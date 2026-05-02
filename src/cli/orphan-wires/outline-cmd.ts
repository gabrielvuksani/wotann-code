/**
 * `wotann ow outline <file>` — drives outlineCode (regex-based code outline,
 * Gemini Code Assist port). Reads `file` from disk and infers the language
 * from its extension.
 */

import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import {
  outlineCode,
  renderOutline,
  type OutlineLanguage,
} from "../../intelligence/code-outline.js";

const EXT_MAP: Readonly<Record<string, OutlineLanguage>> = Object.freeze({
  ".ts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".jsx": "jsx",
  ".mjs": "js",
  ".cjs": "js",
  ".py": "py",
  ".go": "go",
});

function inferLanguage(filePath: string): OutlineLanguage | null {
  return EXT_MAP[extname(filePath).toLowerCase()] ?? null;
}

export function registerOutlineWire(parent: Command): void {
  parent
    .command("outline <file>")
    .description("Outline a source file (functions, classes, exports) via regex fallback")
    .action((file: string) => {
      const lang = inferLanguage(file);
      if (lang === null) {
        process.stderr.write(
          `ow outline: unsupported extension for ${file} (supported: .ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.go)\n`,
        );
        process.exit(1);
      }
      let source: string;
      try {
        source = readFileSync(file, "utf8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`ow outline: cannot read ${file}: ${msg}\n`);
        process.exit(1);
        return;
      }
      const outline = outlineCode(source, lang);
      process.stdout.write(`${renderOutline(outline)}\n`);
      process.exit(0);
    });
}

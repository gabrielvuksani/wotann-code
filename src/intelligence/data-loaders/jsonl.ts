/**
 * jsonl DataLoader.
 *
 * Reads `.jsonl` / `.ndjson` (one JSON value per line). Empty lines are
 * skipped. Each successfully-parsed line becomes its own `LoadedDoc`.
 *
 * Honest envelope: if any line fails to parse, the whole load fails fast
 * with the line number included in `error`. Caller can still handle docs
 * one-by-one by streaming a `buffer` of valid lines.
 *
 * Stdlib only.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import type { DataLoader, LoadOptions, LoadResult, LoadedDoc } from "./registry.js";

const PRETTY_INDENT = 2;

export const jsonlLoader: DataLoader = {
  kind: "jsonl",
  extensions: [".jsonl", ".ndjson"],
  load: async (path: string, opts?: LoadOptions): Promise<LoadResult> => {
    let raw: string;
    try {
      raw = opts?.buffer !== undefined ? opts.buffer : await readFile(path, "utf8");
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        hint: "ensure the path exists and is readable",
      };
    }
    const lines = raw.split(/\r?\n/);
    const docs: LoadedDoc[] = [];
    for (let lineNo = 0; lineNo < lines.length; lineNo++) {
      const line = (lines[lineNo] ?? "").trim();
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        return {
          ok: false,
          error: `JSONL parse error on line ${lineNo + 1}: ${
            err instanceof Error ? err.message : String(err)
          }`,
          hint: "each non-empty line must be a valid JSON value",
        };
      }
      docs.push({
        id: `${path}#${lineNo}`,
        text: JSON.stringify(parsed, null, PRETTY_INDENT),
        source: path,
        meta: {
          kind: "jsonl",
          basename: basename(path),
          lineNumber: lineNo + 1,
        },
      });
    }
    return { ok: true, docs };
  },
};

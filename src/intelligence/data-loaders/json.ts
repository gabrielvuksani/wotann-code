/**
 * json DataLoader.
 *
 * Reads a `.json` file, parses, and emits one `LoadedDoc` whose `text` is
 * the pretty-printed JSON for downstream chunking. If the root is an array
 * of objects, each entry becomes its own doc (id = `path#index`).
 *
 * Stdlib only. Honest failure envelope.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import type { DataLoader, LoadOptions, LoadResult, LoadedDoc } from "./registry.js";

const PRETTY_INDENT = 2;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export const jsonLoader: DataLoader = {
  kind: "json",
  extensions: [".json"],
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        ok: false,
        error: `JSON parse error: ${err instanceof Error ? err.message : String(err)}`,
        hint: "verify the file is valid JSON",
      };
    }
    const meta = { kind: "json", basename: basename(path) };
    if (Array.isArray(parsed)) {
      const docs: LoadedDoc[] = parsed.map((entry, idx) => ({
        id: `${path}#${idx}`,
        text: JSON.stringify(entry, null, PRETTY_INDENT),
        source: path,
        meta: { ...meta, arrayIndex: idx, isObject: isPlainObject(entry) },
      }));
      return { ok: true, docs };
    }
    return {
      ok: true,
      docs: [
        {
          id: path,
          text: JSON.stringify(parsed, null, PRETTY_INDENT),
          source: path,
          meta,
        },
      ],
    };
  },
};

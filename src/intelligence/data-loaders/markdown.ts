/**
 * markdown DataLoader.
 *
 * Reads a `.md`/`.markdown` file, returns a single `LoadedDoc` whose `text`
 * is the raw markdown. Front-matter is not stripped here — `note-ingest`
 * already does that for vault-style ingestion. The chunker can run heading
 * splits downstream.
 *
 * Stdlib only. Honest failure envelope.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import type { DataLoader, LoadOptions, LoadResult } from "./registry.js";

export const markdownLoader: DataLoader = {
  kind: "markdown",
  extensions: [".md", ".markdown"],
  load: async (path: string, opts?: LoadOptions): Promise<LoadResult> => {
    try {
      const text = opts?.buffer !== undefined ? opts.buffer : await readFile(path, "utf8");
      return {
        ok: true,
        docs: [
          {
            id: path,
            text,
            source: path,
            meta: { kind: "markdown", basename: basename(path) },
          },
        ],
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        hint: "ensure the path exists and is readable",
      };
    }
  },
};

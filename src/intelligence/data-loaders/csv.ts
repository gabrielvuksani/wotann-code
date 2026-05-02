/**
 * csv DataLoader.
 *
 * Minimal RFC-4180-style CSV parser (no third-party deps). Supports:
 *   - quoted fields with `""` escapes
 *   - CRLF or LF line endings
 *   - configurable delimiter via `opts.kind` ("csv" or "tsv")
 *
 * Each row becomes a `LoadedDoc` whose `text` is `"col1: v1\ncol2: v2..."`
 * for downstream embedding. The header row is held in `meta.columns`.
 *
 * Stdlib only. Honest failure envelope.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import type { DataLoader, LoadOptions, LoadResult, LoadedDoc } from "./registry.js";

interface ParsedCsv {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function parseCsv(text: string, delim: string): ParsedCsv {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delim) {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      row.push(field);
      field = "";
      // Skip CR if CRLF.
      if (ch === "\r" && text[i + 1] === "\n") i++;
      rows.push(row);
      row = [];
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.length > 0 ? (rows[0] ?? []) : [];
  const body = rows.slice(1).filter((r) => r.length > 0 && !(r.length === 1 && r[0] === ""));
  return { header, rows: body };
}

function rowToText(header: readonly string[], row: readonly string[]): string {
  const lines: string[] = [];
  for (let c = 0; c < header.length; c++) {
    const key = header[c] ?? `col${c}`;
    const val = row[c] ?? "";
    lines.push(`${key}: ${val}`);
  }
  return lines.join("\n");
}

export const csvLoader: DataLoader = {
  kind: "csv",
  extensions: [".csv", ".tsv"],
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
    const explicitTsv = opts?.kind === "tsv" || path.toLowerCase().endsWith(".tsv");
    const delim = explicitTsv ? "\t" : ",";
    const parsed = parseCsv(raw, delim);
    if (parsed.header.length === 0) {
      return {
        ok: false,
        error: "CSV has no header row",
        hint: "first non-empty line must contain column names",
      };
    }
    const docs: LoadedDoc[] = parsed.rows.map((row, idx) => ({
      id: `${path}#${idx}`,
      text: rowToText(parsed.header, row),
      source: path,
      meta: {
        kind: explicitTsv ? "tsv" : "csv",
        basename: basename(path),
        rowIndex: idx,
        columns: parsed.header,
      },
    }));
    return { ok: true, docs };
  },
};

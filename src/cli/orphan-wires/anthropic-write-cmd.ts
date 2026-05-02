/**
 * `wotann ow anthropic-write {xlsx,docx,pdf} ...` — drives the Anthropic
 * skill-format writers in src/skills/anthropic-imports/.
 *
 * The 3 writers (xlsx-writer, docx-writer, pdf-writer) ship pure-Node
 * Open XML / PDF emitters totaling ~990 LOC. They were orphaned in
 * tree (zero non-test importers) until this wire — now reachable via
 * `wotann ow anthropic-write {xlsx,docx,pdf} <out-path>`.
 *
 * Each subcommand accepts --json to ingest a structured document spec
 * from stdin (or a file path), or --smoke to write a minimal
 * smoke-test document. The smoke path is the lowest-friction "verify
 * the writer works" mode.
 *
 * Round 63 wire: closes 3 orphans (xlsx-writer, docx-writer,
 * pdf-writer) in one CLI module. The writers themselves remain pure
 * functions (no I/O); the CLI surface is the impure shell.
 */

import type { Command } from "commander";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import {
  createXlsxBuffer,
  smokeXlsxWorkbook,
  type XlsxWorkbook,
} from "../../skills/anthropic-imports/xlsx-writer.js";
import {
  createDocxBuffer,
  smokeDocument,
  type DocxDocument,
} from "../../skills/anthropic-imports/docx-writer.js";
import {
  createPdfBuffer,
  smokePdfDocument,
  type PdfDocument,
} from "../../skills/anthropic-imports/pdf-writer.js";

interface WriteOpts {
  readonly smoke?: boolean;
  readonly spec?: string;
}

function loadSpec<T>(specPath: string | undefined, smoke: boolean, smokeFn: () => T): T {
  if (smoke) return smokeFn();
  if (!specPath) {
    process.stderr.write(
      "error: must pass --smoke or --spec <path-to-json>; --smoke writes a minimal sample\n",
    );
    process.exit(2);
  }
  if (!existsSync(specPath)) {
    process.stderr.write(`error: spec file not found: ${specPath}\n`);
    process.exit(2);
  }
  try {
    return JSON.parse(readFileSync(specPath, "utf-8")) as T;
  } catch (err) {
    process.stderr.write(
      `error: failed to parse JSON spec: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
}

export function registerAnthropicWriteWire(parent: Command): void {
  const cmd = parent
    .command("anthropic-write")
    .description("Write Anthropic skill-format documents (xlsx / docx / pdf)");

  cmd
    .command("xlsx <out-path>")
    .description("Emit a .xlsx workbook (Open XML SpreadsheetML)")
    .option("--smoke", "Use a minimal smoke workbook instead of reading a spec", false)
    .option("--spec <path>", "Path to JSON workbook spec (XlsxWorkbook shape)")
    .action((outPath: string, opts: WriteOpts) => {
      const workbook = loadSpec<XlsxWorkbook>(opts.spec, opts.smoke ?? false, smokeXlsxWorkbook);
      const buffer = createXlsxBuffer(workbook);
      writeFileSync(outPath, buffer);
      process.stdout.write(`wrote ${buffer.length} bytes to ${outPath}\n`);
      process.exit(0);
    });

  cmd
    .command("docx <out-path>")
    .description("Emit a .docx document (Open XML WordprocessingML)")
    .option("--smoke", "Use a minimal smoke document instead of reading a spec", false)
    .option("--spec <path>", "Path to JSON document spec (DocxDocument shape)")
    .action((outPath: string, opts: WriteOpts) => {
      const doc = loadSpec<DocxDocument>(opts.spec, opts.smoke ?? false, smokeDocument);
      const buffer = createDocxBuffer(doc);
      writeFileSync(outPath, buffer);
      process.stdout.write(`wrote ${buffer.length} bytes to ${outPath}\n`);
      process.exit(0);
    });

  cmd
    .command("pdf <out-path>")
    .description("Emit a .pdf document (PDF 1.4 stream)")
    .option("--smoke", "Use a minimal smoke document instead of reading a spec", false)
    .option("--spec <path>", "Path to JSON document spec (PdfDocument shape)")
    .action((outPath: string, opts: WriteOpts) => {
      const doc = loadSpec<PdfDocument>(opts.spec, opts.smoke ?? false, smokePdfDocument);
      const buffer = createPdfBuffer(doc);
      writeFileSync(outPath, buffer);
      process.stdout.write(`wrote ${buffer.length} bytes to ${outPath}\n`);
      process.exit(0);
    });
}

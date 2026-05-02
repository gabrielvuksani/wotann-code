/**
 * RL feedback export — Cursor accept/reject pairs for DPO/RM training.
 *
 * WHAT
 *   Every time a user accepts or rejects an agent suggestion, that's
 *   a free preference label. Cursor exports these as DPO-formatted
 *   {prompt, chosen, rejected} triples that any RM/DPO trainer can
 *   consume (HuggingFace TRL, Axolotl, OpenRLHF, etc.).
 *
 *   This module's contract:
 *     - Caller owns the corrections array (no I/O here).
 *     - Output is JSONL: one JSON object per line, no trailing comma.
 *     - Pure function. Deterministic on inputs.
 *
 * SHAPE
 *   Each output line:
 *     { "prompt": "<user instruction>",
 *       "chosen": "<accepted output>",
 *       "rejected": "<rejected output>",
 *       "metadata": { ...optional structured metadata } }
 *
 *   Skipped corrections (missing chosen OR rejected) are reported via
 *   the return type, not silently dropped — WOTANN quality bar #5
 *   (honest stubs over silent success).
 *
 * REFERENCE
 *   Round 58 competitor analysis — Cursor RL accept/reject pairs.
 */

// -- Types -------------------------------------------------------------------

/**
 * One correction record from the caller. Both `chosen` and `rejected`
 * are required for the record to be exportable; if either is missing
 * the record is skipped (and counted in the result.skipped tally).
 */
export interface CorrectionRecord {
  readonly prompt: string;
  readonly chosen?: string;
  readonly rejected?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/**
 * Configuration knobs for the export.
 */
export interface ExportOptions {
  readonly minPromptLength: number;
  readonly minOutputLength: number;
  readonly stripWhitespace: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = Object.freeze({
  minPromptLength: 1,
  minOutputLength: 1,
  stripWhitespace: true,
});

/**
 * The export's return shape: the JSONL string PLUS a structured
 * skip-report for transparency.
 */
export interface ExportResult {
  readonly jsonl: string;
  readonly emittedCount: number;
  readonly skipped: ReadonlyArray<{
    readonly index: number;
    readonly reason: string;
  }>;
}

// -- Pure helpers ------------------------------------------------------------

function normalize(s: string, strip: boolean): string {
  return strip ? s.trim() : s;
}

function checkSkippable(rec: CorrectionRecord, opts: ExportOptions): string | null {
  if (
    typeof rec.prompt !== "string" ||
    normalize(rec.prompt, opts.stripWhitespace).length < opts.minPromptLength
  ) {
    return "missing or too-short prompt";
  }
  if (
    typeof rec.chosen !== "string" ||
    normalize(rec.chosen, opts.stripWhitespace).length < opts.minOutputLength
  ) {
    return "missing or too-short chosen";
  }
  if (
    typeof rec.rejected !== "string" ||
    normalize(rec.rejected, opts.stripWhitespace).length < opts.minOutputLength
  ) {
    return "missing or too-short rejected";
  }
  if (rec.chosen === rec.rejected) {
    return "chosen equals rejected — useless preference pair";
  }
  return null;
}

function buildLine(rec: CorrectionRecord, opts: ExportOptions): string {
  const obj: Record<string, unknown> = {
    prompt: normalize(rec.prompt, opts.stripWhitespace),
    chosen: normalize(rec.chosen ?? "", opts.stripWhitespace),
    rejected: normalize(rec.rejected ?? "", opts.stripWhitespace),
  };
  if (rec.metadata !== undefined) {
    obj.metadata = rec.metadata;
  }
  return JSON.stringify(obj);
}

// -- Main entry point --------------------------------------------------------

/**
 * Export an array of corrections as JSONL. Pure. Never throws.
 *
 * @param corrections array of corrections supplied by the caller
 * @param options     optional export options; uses DEFAULT_EXPORT_OPTIONS otherwise
 * @returns           ExportResult with `jsonl`, `emittedCount`, and `skipped` array
 */
export function exportRlPairs(
  corrections: ReadonlyArray<CorrectionRecord>,
  options: ExportOptions = DEFAULT_EXPORT_OPTIONS,
): ExportResult {
  if (!Array.isArray(corrections)) {
    return Object.freeze({
      jsonl: "",
      emittedCount: 0,
      skipped: Object.freeze([{ index: -1, reason: "input was not an array" }]),
    });
  }

  const lines: string[] = [];
  const skipped: { index: number; reason: string }[] = [];

  for (let i = 0; i < corrections.length; i++) {
    const rec = corrections[i];
    if (rec === undefined) {
      skipped.push({ index: i, reason: "undefined entry" });
      continue;
    }
    const skipReason = checkSkippable(rec, options);
    if (skipReason !== null) {
      skipped.push({ index: i, reason: skipReason });
      continue;
    }
    lines.push(buildLine(rec, options));
  }

  return Object.freeze({
    jsonl: lines.join("\n"),
    emittedCount: lines.length,
    skipped: Object.freeze(skipped),
  });
}

/**
 * Parse a JSONL string back into corrections. Useful for round-trip
 * tests and downstream validation.
 */
export function parseRlPairs(jsonl: string): ReadonlyArray<{
  prompt: string;
  chosen: string;
  rejected: string;
  metadata?: Readonly<Record<string, unknown>>;
}> {
  if (typeof jsonl !== "string" || jsonl.length === 0) {
    return [];
  }
  const out: {
    prompt: string;
    chosen: string;
    rejected: string;
    metadata?: Readonly<Record<string, unknown>>;
  }[] = [];
  for (const line of jsonl.split("\n")) {
    if (line.length === 0) continue;
    try {
      const obj = JSON.parse(line);
      if (
        typeof obj === "object" &&
        obj !== null &&
        typeof obj.prompt === "string" &&
        typeof obj.chosen === "string" &&
        typeof obj.rejected === "string"
      ) {
        out.push(obj);
      }
    } catch {
      // Skip malformed lines silently here — caller can re-validate.
    }
  }
  return Object.freeze(out);
}

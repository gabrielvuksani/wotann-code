/**
 * `wotann blast-radius` — surface the `getBlastRadius()` intelligence
 * primitive as a CLI command. Wires `src/intelligence/blast-radius.ts`
 * (previously a zombie — implemented, exported deeply, but unreachable
 * via the CLI surface) so users can run:
 *
 *   wotann blast-radius MySymbol [--root .] [--lang typescript]
 *   wotann blast-radius MySymbol --json
 *
 * Pure handler (like `intent.ts` and `grep.ts`): returns
 * `{ success, lines, error? }`. The CLI shell in `src/index.ts` decides
 * exit codes + how to print. No `console.log`, no `process.exit`.
 *
 * Output modes:
 *   - Default ("pretty"): one line per usage of the form
 *       `<path>:<line>:<column>  <preview>`
 *     preceded by a header (`blast-radius "<sym>" — N usage(s)…`) and
 *     followed by the LOW USAGE / engine-unavailable warning if any.
 *   - JSON (`json: true`): a single line containing
 *     `JSON.stringify(BlastRadiusResult)` — fully round-trippable. The
 *     `usages` array, `truncated`, and `warning` are preserved exactly.
 *
 * Honest failure modes (QB #6): the underlying primitive NEVER throws;
 * it surfaces "engine unavailable: …" warnings. This handler maps those
 * to `success: false` only when the warning carries an
 * "engine unavailable" prefix AND we have no usages — every other
 * shape (including a clean LOW USAGE) is `success: true` because the
 * search itself ran cleanly.
 *
 * Per-call state (QB #7): zero module-global mutation. Each call
 * builds a fresh options bag.
 */

import {
  getBlastRadius,
  type BlastRadiusResult,
  type Language,
} from "../../intelligence/blast-radius.js";

// ── Public types ────────────────────────────────────────────────

export interface BlastRadiusCommandOptions {
  readonly symbol: string;
  readonly rootDir: string;
  readonly languages?: readonly Language[];
  readonly maxUsages?: number;
  readonly json?: boolean;
}

export interface BlastRadiusCommandResult {
  success: boolean;
  lines: readonly string[];
  error?: string;
}

// ── Entry point ────────────────────────────────────────────────

export async function runBlastRadiusCommand(
  opts: BlastRadiusCommandOptions,
): Promise<BlastRadiusCommandResult> {
  // Pre-validate symbol up front. The primitive also guards this, but
  // returning a structured `error` here gives the shell something to
  // surface as a non-zero exit without re-parsing the warning.
  if (opts.symbol.trim().length === 0) {
    return {
      success: false,
      lines: [],
      error: "blast-radius requires a non-empty <symbol>",
    };
  }

  const result = await getBlastRadius({
    symbol: opts.symbol,
    rootDir: opts.rootDir,
    ...(opts.languages !== undefined ? { languages: opts.languages } : {}),
    ...(opts.maxUsages !== undefined ? { maxUsages: opts.maxUsages } : {}),
  });

  // JSON path — emit a single serialized line. Keeps tooling pipelines
  // simple: `wotann blast-radius foo --json | jq …`. We intentionally do
  // NOT pretty-print (2-space indent) so downstream stream parsers can
  // line-split.
  if (opts.json === true) {
    const engineFailed = isEngineUnavailable(result);
    return {
      success: !engineFailed,
      lines: [JSON.stringify(serialize(result))],
      ...(engineFailed && result.warning ? { error: result.warning } : {}),
    };
  }

  // Pretty path.
  const engineFailed = isEngineUnavailable(result);
  const lines = formatPretty(result);
  return {
    success: !engineFailed,
    lines,
    ...(engineFailed && result.warning ? { error: result.warning } : {}),
  };
}

// ── Helpers ────────────────────────────────────────────────────

/**
 * An "engine unavailable" warning is the primitive's signal that no
 * backend produced results (e.g. rootDir missing, every engine errored).
 * It is distinct from a LOW USAGE warning, which is a legitimate clean
 * answer ("we searched and found ≤1 hit"). We treat the former as a CLI
 * failure (exit non-zero) and the latter as success.
 */
function isEngineUnavailable(result: BlastRadiusResult): boolean {
  if (result.warning === null) return false;
  return result.warning.startsWith("engine unavailable");
}

interface SerializedResult {
  readonly symbol: string;
  readonly usages: readonly {
    readonly path: string;
    readonly line: number;
    readonly column: number;
    readonly preview: string;
  }[];
  readonly truncated: boolean;
  readonly warning: string | null;
}

function serialize(result: BlastRadiusResult): SerializedResult {
  return {
    symbol: result.symbol,
    usages: result.usages.map((u) => ({
      path: u.path,
      line: u.line,
      column: u.column,
      preview: u.preview,
    })),
    truncated: result.truncated,
    warning: result.warning,
  };
}

function formatPretty(result: BlastRadiusResult): readonly string[] {
  const lines: string[] = [];
  const fileCount = countDistinctFiles(result.usages);
  const truncSuffix = result.truncated ? " (truncated)" : "";
  lines.push(
    `blast-radius "${result.symbol}" — ${result.usages.length} usage(s) across ${fileCount} file(s)${truncSuffix}`,
  );

  if (result.usages.length === 0) {
    lines.push("  (no matches)");
  } else {
    for (const u of result.usages) {
      lines.push(`  ${u.path}:${u.line}:${u.column}  ${u.preview}`);
    }
  }

  if (result.warning !== null) {
    lines.push(`  ! ${result.warning}`);
  }

  return lines;
}

function countDistinctFiles(usages: readonly { readonly path: string }[]): number {
  const set = new Set<string>();
  for (const u of usages) set.add(u.path);
  return set.size;
}

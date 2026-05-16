/**
 * `wotann see <path>` — vision pipeline standalone CLI.
 *
 * Closes the gap identified in docs/audit-2026-05-16/cross-surface-matrix.md:
 * the vision pipeline (src/vision/) is wired through provider adapters when
 * an image lands in a chat turn, but had no standalone CLI verb so users
 * couldn't introspect what the pipeline sees about a file.
 *
 * Behaviour:
 *   - Reads the file at <path> off disk.
 *   - Runs `fromBuffer` from src/vision/ingest.ts → MIME sniff +
 *     SHA-256 hash + size + media kind.
 *   - Prints a structured summary (one-line OR JSON via --json).
 *   - Honest failure: when MIME is rejected (sniff returned null) or
 *     size exceeds the 50MB pre-resize cap, surfaces a structured error
 *     line so callers see what's wrong instead of silent.
 *
 * QB #6 honest stubs: when the path doesn't exist or read fails, returns
 * a clean error envelope, never throws into the shell. QB #7 per-call
 * state: every invocation is independent — no shared cache, no mutable
 * module-global.
 *
 * NOT in scope here (separate follow-up): describe(image) via a vision-
 * capable LLM. The standalone verb's job is to expose what the harness
 * KNOWS about the file (deterministic), not to spend API tokens on
 * captioning. Captioning is a chat-turn concern.
 */

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { fromBuffer, type IngestResult } from "../../vision/ingest.js";

export interface SeeCommandOptions {
  /** Absolute or workspace-relative path to the file. */
  readonly path: string;
  /** Emit raw JSON instead of the human-formatted line. */
  readonly json?: boolean;
}

export interface SeeCommandResult {
  readonly ok: boolean;
  readonly path: string;
  readonly mime?: string;
  readonly kind?: string;
  readonly bytes?: number;
  readonly sha256?: string;
  readonly error?: string;
}

/**
 * Run the see command. Returns a structured result; never throws.
 */
export async function runSeeCommand(opts: SeeCommandOptions): Promise<SeeCommandResult> {
  const target = opts.path.trim();
  if (target.length === 0) {
    return { ok: false, path: target, error: "path is empty" };
  }
  if (!existsSync(target)) {
    return { ok: false, path: target, error: "file not found" };
  }

  let bytes: Buffer;
  try {
    bytes = await readFile(target);
  } catch (err) {
    return {
      ok: false,
      path: target,
      error: `read failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const result: IngestResult = fromBuffer(bytes, { filename: basename(target) });
  if (!result.ok) {
    return {
      ok: false,
      path: target,
      error: result.detail !== undefined ? `${result.error}: ${result.detail}` : result.error,
    };
  }

  return {
    ok: true,
    path: target,
    mime: result.input.mime,
    kind: result.input.kind,
    bytes: result.input.sizeBytes ?? bytes.length,
    sha256: result.input.hash ?? "",
  };
}

/**
 * Format the result for human display. JSON is the caller's job via
 * `JSON.stringify(result)`. This is the readable single-line form
 * surface tests can assert against.
 */
export function formatSeeResult(r: SeeCommandResult): string {
  if (!r.ok) {
    return `see · ${r.path} · error: ${r.error ?? "unknown"}`;
  }
  const kb = ((r.bytes ?? 0) / 1024).toFixed(1);
  const shortHash = (r.sha256 ?? "").slice(0, 12);
  return `see · ${r.path} · ${r.kind ?? "?"} · ${r.mime ?? "?"} · ${kb} KB · sha256:${shortHash}…`;
}

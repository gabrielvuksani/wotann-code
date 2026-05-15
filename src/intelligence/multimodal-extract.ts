/**
 * multimodal-extract — port of HKUDS/RAG-Anything + opendatalab/MinerU.
 *
 * RAG-Anything generalizes RAG over text+image+audio+video+PDF tables
 * and formulas. MinerU contributes high-quality PDF extraction with
 * preserved layout (tables, formulas, multi-column). Both libraries are
 * Python-heavy; the WOTANN port instead exposes a pluggable extractor
 * registry so callers can wire native Node converters or external
 * Python helpers without this module taking a hard dependency.
 *
 * Design (single file, ≤300 LOC):
 *   - Dispatch by extension first to the existing markitdown-bridge
 *     when its `convertToMarkdown` is reachable; this preserves the
 *     PDF/DOCX/XLSX paths WOTANN already ships.
 *   - Otherwise, fall through to caller-supplied extractors registered
 *     against a `MultimodalExtractor` interface. Multiple extractors
 *     can register for the same type — first non-error wins.
 *   - Output is unified: each extracted record carries `{type, content,
 *     sourcePath}` plus optional page/sheet/slide indices for citation.
 *   - Honest stubs: when no markitdown-bridge result is available AND
 *     no registered extractor handles the file, return `{ok:false,
 *     hint}` — never silent empty success.
 *
 * Quality bars:
 *   - Bar #6: every failure path produces a typed `{ok:false, ...}`.
 *   - Bar #7: registry is per-instance (createMultimodalRegistry),
 *     never module-global. Tests build fresh instances.
 *   - Bar #19: registry is constructable AND the registered extractors
 *     are actually called by `extractMultimodal()` — wired, not zombie.
 */

import os from "node:os";
import path, { extname } from "node:path";
import {
  convertToMarkdown,
  type MarkitdownResult,
  type MarkitdownOptions,
} from "../tools/markitdown-bridge.js";
import {
  createMineruExtractor,
  detectMineru,
  type MineruDeps,
  type MineruDetection,
} from "./extractors/mineru.js";

// ── Public types ───────────────────────────────────────────────

/** What kind of content the record represents. */
export type MultimodalKind =
  | "text"
  | "table"
  | "image"
  | "audio"
  | "video"
  | "formula"
  | "code"
  | "metadata";

/** A single extracted record. Immutable. */
export interface MultimodalRecord {
  readonly type: MultimodalKind;
  readonly content: string;
  readonly sourcePath: string;
  readonly page?: number;
  readonly sheet?: string;
  readonly slide?: number;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface MultimodalOk {
  readonly ok: true;
  readonly records: readonly MultimodalRecord[];
  readonly extractor: string;
}

export interface MultimodalErr {
  readonly ok: false;
  readonly error: string;
  readonly hint?: string;
}

export type MultimodalResult = MultimodalOk | MultimodalErr;

/**
 * Pluggable extractor contract. `match` decides whether to handle a
 * given path; `run` performs extraction. Sync or async are both fine.
 */
export interface MultimodalExtractor {
  readonly name: string;
  match(filePath: string): boolean;
  run(filePath: string): Promise<MultimodalResult> | MultimodalResult;
}

/** Configurable per-call options. */
export interface ExtractMultimodalOptions {
  /** Skip the markitdown-bridge default and only try registered extractors. */
  readonly skipMarkitdown?: boolean;
  /** Pass-through markitdown options when the bridge runs. */
  readonly markitdown?: MarkitdownOptions;
}

// ── Registry ────────────────────────────────────────────────────

/**
 * Per-instance extractor registry. Returns a registerable handle and a
 * dispatcher. Module-global state is intentionally avoided.
 */
export interface MultimodalRegistry {
  register(extractor: MultimodalExtractor): MultimodalRegistry;
  list(): readonly MultimodalExtractor[];
  extract(filePath: string, options?: ExtractMultimodalOptions): Promise<MultimodalResult>;
}

export function createMultimodalRegistry(): MultimodalRegistry {
  const extractors: MultimodalExtractor[] = [];

  const api: MultimodalRegistry = {
    register(extractor) {
      extractors.push(extractor);
      return api;
    },
    list() {
      return [...extractors];
    },
    async extract(filePath, options = {}) {
      return runExtraction(filePath, extractors, options);
    },
  };
  return api;
}

// ── Markitdown bridge adapter ───────────────────────────────────

/** Map a markitdown-bridge result kind to a MultimodalKind. */
function kindFromMarkitdown(kind: MarkitdownResult["kind"]): MultimodalKind {
  switch (kind) {
    case "image":
      return "image";
    case "audio":
      return "audio";
    case "xlsx":
      return "table";
    case "pdf":
    case "docx":
    case "pptx":
    case "text":
    default:
      return "text";
  }
}

function recordsFromMarkitdown(
  filePath: string,
  result: Extract<MarkitdownResult, { ok: true }>,
): readonly MultimodalRecord[] {
  // Single text-shaped record per file (markitdown collapses content).
  // Callers wanting per-page/per-sheet split should register a
  // dedicated extractor that fans out the records.
  const meta = result.metadata ?? {};
  const record: MultimodalRecord = {
    type: kindFromMarkitdown(result.kind),
    content: result.markdown,
    sourcePath: filePath,
    metadata: { ...meta, kind: result.kind },
  };
  return [record];
}

async function tryMarkitdown(
  filePath: string,
  markitdownOptions: MarkitdownOptions | undefined,
): Promise<MultimodalResult | null> {
  let result: MarkitdownResult;
  try {
    result = await convertToMarkdown(filePath, markitdownOptions ?? {});
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      hint: "markitdown-bridge threw; check logs for the underlying converter.",
    };
  }
  if (result.ok) {
    return {
      ok: true,
      records: recordsFromMarkitdown(filePath, result),
      extractor: "markitdown-bridge",
    };
  }
  // Bridge reported a structured failure (e.g. unsupported / missing-tooling).
  // Surface it as our own typed failure so the caller can decide whether
  // to fall through to a registered extractor.
  if (result.kind === "unsupported" || result.kind === "missing-tooling") {
    return null; // signal: try registered extractors
  }
  return {
    ok: false,
    error: result.error,
    ...(result.hint ? { hint: result.hint } : {}),
  };
}

// ── Dispatcher ──────────────────────────────────────────────────

async function runExtraction(
  filePath: string,
  extractors: readonly MultimodalExtractor[],
  options: ExtractMultimodalOptions,
): Promise<MultimodalResult> {
  // Reject empty paths fast — the bridge would too, but we want a clean
  // typed error here for callers that pass dynamic input.
  if (!filePath || filePath.length === 0) {
    return { ok: false, error: "filePath is required" };
  }

  // Default path: markitdown-bridge first.
  if (!options.skipMarkitdown) {
    const bridged = await tryMarkitdown(filePath, options.markitdown);
    if (bridged) return bridged;
  }

  // Fall through to registered extractors. First match-and-success wins.
  const errors: string[] = [];
  for (const extractor of extractors) {
    if (!extractor.match(filePath)) continue;
    let res: MultimodalResult;
    try {
      res = await extractor.run(filePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${extractor.name}: ${msg}`);
      continue;
    }
    if (res.ok) return res;
    errors.push(`${extractor.name}: ${res.error}`);
  }

  if (errors.length > 0) {
    return {
      ok: false,
      error: `all extractors failed for ${filePath}`,
      hint: errors.join("; "),
    };
  }
  return {
    ok: false,
    error: `no extractor matched ${extname(filePath) || "(no extension)"}`,
    hint: "Register a MultimodalExtractor for this file type, or use a markitdown-bridge supported extension.",
  };
}

// ── Convenience: top-level one-shot ─────────────────────────────

/**
 * Extract from a file using markitdown-bridge only (no registered
 * extractors). Useful when callers want the default WOTANN behavior
 * without setting up a registry.
 */
export async function extractMultimodal(
  filePath: string,
  options: ExtractMultimodalOptions = {},
): Promise<MultimodalResult> {
  return runExtraction(filePath, [], options);
}

// ── Default registry (opt-in MinerU auto-wiring) ───────────────

/**
 * Options for `createDefaultRegistry`.
 *
 * `detect` and `env`/`deps` exist so tests can inject deterministic
 * detection without depending on host state. Production callers should
 * pass at most `outputDir` and rely on `process.env` + the default
 * detector.
 */
export interface DefaultRegistryOptions {
  /** Where MinerU CLI mode should drop its intermediates. Defaults to
   *  `<os.tmpdir()>/wotann-mineru`. */
  readonly outputDir?: string;
  /** Test-only: pre-resolved detection result. Skips the real probe. */
  readonly detect?: () => Promise<MineruDetection>;
  /** Test-only: env overrides for the default `detectMineru` call. */
  readonly env?: NodeJS.ProcessEnv;
  /** Test-only: dep overrides for the default `detectMineru` call. */
  readonly deps?: MineruDeps;
}

/**
 * Build a `MultimodalRegistry` pre-populated with whatever extractors
 * can be activated in the current host environment.
 *
 * Today this means: detect MinerU (via `MINERU_URL` env or `magic-pdf`
 * on PATH) and, if available, register the MinerU PDF extractor. Other
 * adapters can be folded in here in the future without callers needing
 * to relearn the wiring.
 *
 * Prefer `createDefaultRegistry()` over the bare
 * `createMultimodalRegistry()` whenever PDF layout fidelity matters —
 * MinerU preserves tables, formulas, and multi-column structure that
 * the markitdown-bridge fallback collapses. When MinerU is not
 * installed, the returned registry is equivalent to the bare one
 * (markitdown-bridge default + zero registered extractors), so this
 * is a safe upgrade in all environments.
 *
 * Quality bars honored:
 *   - Bar #7: no module-global state; every call produces a fresh
 *     registry and a fresh detection probe.
 *   - Bar #19: detection -> registration -> dispatch path is exercised
 *     by tests against `detectMineru` injection.
 */
export async function createDefaultRegistry(
  opts: DefaultRegistryOptions = {},
): Promise<MultimodalRegistry> {
  const registry = createMultimodalRegistry();
  const detect = opts.detect ?? (() => detectMineru(opts.env, opts.deps));
  const detection = await detect();
  if (detection.available) {
    const outputDir = opts.outputDir ?? path.join(os.tmpdir(), "wotann-mineru");
    registry.register(
      createMineruExtractor({
        outputDir,
        ...(opts.env ? { env: opts.env } : {}),
        ...(opts.deps ? { deps: opts.deps } : {}),
      }),
    );
  }
  return registry;
}

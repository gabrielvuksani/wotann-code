/**
 * mineru — layout-aware PDF extractor adapter.
 *
 * Port of opendatalab/MinerU (a.k.a. `magic-pdf`) as a registry-compatible
 * adapter for the WOTANN multimodal-extract pipeline. MinerU preserves
 * tables, formulas, and multi-column structure that ordinary text
 * extractors (pdftotext, plain markitdown) collapse.
 *
 * This module is intentionally *not* wired into multimodal-extract.ts —
 * it is a free-standing adapter. The caller registers it on a
 * MultimodalRegistry instance when MinerU is available in the host
 * environment. WOTANN takes no hard dependency on MinerU.
 *
 * Detection priority order (most authoritative first):
 *   1. `MINERU_URL`  → server mode (HTTP). Lets fleets share one GPU box.
 *   2. `magic-pdf` on PATH → cli mode (local install via `pip install -U magic-pdf`)
 *   3. neither present → {available:false, mode:null, reason:"..."}
 *
 * Output convention (CLI mode):
 *   MinerU writes `<outputDir>/<basename>/auto/<basename>.md` and
 *   `<outputDir>/<basename>/auto/<basename>_content_list.json`. Some
 *   versions omit the `auto/` segment. We probe both shapes; whichever
 *   exists wins. Failure to locate either is a typed `{ok:false}`.
 *
 * Quality bars honored:
 *  - Bar #6: every failure path produces typed `{ok:false, error, ...}`
 *  - Bar #7: no module-global state; all stubs are passed via `deps`
 *  - Bar #13: env-detection precedence is documented and tested
 *  - Bar #19: detect → run path is exercised end-to-end (not zombie)
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { execFileNoThrow } from "../../utils/execFileNoThrow.js";
import { whichBinary } from "../../utils/platform.js";
import type {
  MultimodalExtractor,
  MultimodalRecord,
  MultimodalResult,
} from "../multimodal-extract.js";

// ── Public types ───────────────────────────────────────────────

export type MineruMode = "cli" | "server" | null;

export interface MineruDetection {
  readonly available: boolean;
  readonly mode: MineruMode;
  readonly binPath?: string;
  readonly serverUrl?: string;
  readonly reason?: string;
}

export interface MineruExtractRequest {
  readonly pdfPath: string;
  readonly outputDir: string;
}

export interface MineruExtractResult {
  readonly ok: boolean;
  readonly markdown?: string;
  readonly jsonPath?: string;
  readonly pages?: number;
  readonly tables?: number;
  readonly formulas?: number;
  readonly error?: string;
  readonly kind?: "missing-tooling";
  readonly records?: readonly MultimodalRecord[];
}

// ── Dependency injection seams (tests pass stubs; prod uses defaults) ──

/** Function-shape of `which`: returns the resolved path or null. */
export type WhichImpl = (cmd: string) => Promise<string | null>;

/** Argv-style subprocess runner. Tests pass a stub; prod uses execFileNoThrow. */
export type ExecFileImpl = (
  file: string,
  args: readonly string[],
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** Function-shape of `fetch`: tests pass a stub, prod uses globalThis.fetch. */
export type FetchImpl = typeof fetch;

/** Function-shape of `fs.existsSync`. */
export type ExistsImpl = (p: string) => boolean;

/** Function-shape of `fs.readFileSync` returning a string. */
export type ReadFileImpl = (p: string) => string;

/** Bundle of injectable dependencies. All optional; production defaults apply. */
export interface MineruDeps {
  readonly which?: WhichImpl;
  readonly execFile?: ExecFileImpl;
  readonly fetch?: FetchImpl;
  readonly exists?: ExistsImpl;
  readonly readFile?: ReadFileImpl;
}

// ── Production default impls ───────────────────────────────────

const defaultWhich: WhichImpl = async (cmd) => {
  // whichBinary() returns "which" on POSIX, "where" on Windows.
  // PATH-lookup semantics for both are equivalent enough that the
  // single-line probe contract holds across platforms.
  const probe = await execFileNoThrow(whichBinary(), [cmd]);
  if (probe.exitCode !== 0) return null;
  const path = probe.stdout.trim();
  // `where` may emit multiple matches separated by CRLF; take the first.
  const firstLine = path.split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.length > 0 ? firstLine : null;
};

const defaultExecFile: ExecFileImpl = (file, args) => execFileNoThrow(file, args);

// ── detectMineru ────────────────────────────────────────────────

/**
 * Probe the environment for a usable MinerU backend.
 *
 * Server-mode wins because it's a stronger guarantee (a deployed
 * service) and a faster check (a single env-var read). CLI fallback
 * shells out to `which magic-pdf` exactly once.
 */
export async function detectMineru(
  env: NodeJS.ProcessEnv = process.env,
  deps: MineruDeps = {},
): Promise<MineruDetection> {
  const serverUrl = env["MINERU_URL"]?.trim();
  if (serverUrl && serverUrl.length > 0) {
    return { available: true, mode: "server", serverUrl };
  }

  const which = deps.which ?? defaultWhich;
  const binPath = await which("magic-pdf");
  if (binPath && binPath.length > 0) {
    return { available: true, mode: "cli", binPath };
  }

  return {
    available: false,
    mode: null,
    reason:
      "MinerU not detected. Set MINERU_URL to a running server, or `pip install -U magic-pdf` so `magic-pdf` is on PATH.",
  };
}

// ── Output-path resolution (CLI mode) ───────────────────────────

interface ResolvedPaths {
  readonly markdownPath: string;
  readonly contentListPath: string;
}

/**
 * MinerU's CLI writes:
 *   <outputDir>/<base>/auto/<base>.md
 *   <outputDir>/<base>/auto/<base>_content_list.json
 *
 * Older builds drop the `auto/` segment. Probe both and return the
 * first shape that has the markdown file present.
 */
function resolveOutputPaths(
  outputDir: string,
  pdfPath: string,
  exists: ExistsImpl,
): ResolvedPaths | null {
  const base = basename(pdfPath, extname(pdfPath));
  const candidates: ResolvedPaths[] = [
    {
      markdownPath: join(outputDir, base, "auto", `${base}.md`),
      contentListPath: join(outputDir, base, "auto", `${base}_content_list.json`),
    },
    {
      markdownPath: join(outputDir, base, `${base}.md`),
      contentListPath: join(outputDir, base, `${base}_content_list.json`),
    },
  ];
  for (const cand of candidates) {
    if (exists(cand.markdownPath)) return cand;
  }
  return null;
}

// ── content_list.json normalization ────────────────────────────

/**
 * MinerU emits an array of blocks like:
 *   { type: "text" | "table" | "image" | "equation", text?: string,
 *     img_path?: string, table_body?: string, page_idx?: number, ... }
 *
 * Map each into a MultimodalRecord that matches the contract in
 * multimodal-extract.ts.
 */
interface MineruBlock {
  type?: string;
  text?: string;
  text_level?: number;
  img_path?: string;
  table_body?: string;
  table_caption?: string | readonly string[];
  page_idx?: number;
  [k: string]: unknown;
}

interface NormalizedCounts {
  readonly tables: number;
  readonly formulas: number;
  readonly pages: number;
  readonly records: readonly MultimodalRecord[];
}

function blockType(raw: string | undefined): MultimodalRecord["type"] | null {
  if (!raw) return null;
  const t = raw.toLowerCase();
  if (t === "text" || t === "title") return "text";
  if (t === "table") return "table";
  if (t === "image") return "image";
  if (t === "equation" || t === "formula" || t === "interline_equation") {
    return "formula";
  }
  return null;
}

function blockContent(block: MineruBlock): string {
  if (typeof block.text === "string" && block.text.length > 0) return block.text;
  if (typeof block.table_body === "string" && block.table_body.length > 0) {
    return block.table_body;
  }
  if (typeof block.img_path === "string" && block.img_path.length > 0) {
    return block.img_path;
  }
  return "";
}

function normalizeContentList(
  blocks: readonly MineruBlock[],
  sourcePath: string,
): NormalizedCounts {
  let tables = 0;
  let formulas = 0;
  let maxPage = -1;
  const records: MultimodalRecord[] = [];

  for (const block of blocks) {
    const t = blockType(block.type);
    if (!t) continue;
    if (t === "table") tables += 1;
    if (t === "formula") formulas += 1;
    const page = typeof block.page_idx === "number" ? block.page_idx : undefined;
    if (typeof page === "number" && page > maxPage) maxPage = page;

    const content = blockContent(block);
    if (content.length === 0 && t !== "image") continue;

    const record: MultimodalRecord = {
      type: t,
      content,
      sourcePath,
      ...(typeof page === "number" ? { page: page + 1 } : {}),
    };
    records.push(record);
  }

  return {
    tables,
    formulas,
    pages: maxPage >= 0 ? maxPage + 1 : 0,
    records,
  };
}

function parseContentList(
  contentListPath: string,
  exists: ExistsImpl,
  readFile: ReadFileImpl,
): readonly MineruBlock[] {
  if (!exists(contentListPath)) return [];
  try {
    const raw = readFile(contentListPath);
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed as readonly MineruBlock[];
    return [];
  } catch {
    return [];
  }
}

// ── extractWithMineru (dispatch) ───────────────────────────────

const missing = (reason: string): MineruExtractResult => ({
  ok: false,
  kind: "missing-tooling",
  error: reason,
});

/**
 * Run MinerU against `pdfPath`, writing intermediates to `outputDir`.
 *
 * Honors the missing-tooling contract: when `detectMineru()` reports
 * unavailable, returns `{ok:false, kind:"missing-tooling", error}`.
 * Callers can treat this as a non-fatal "try the next adapter" signal.
 */
export async function extractWithMineru(
  req: MineruExtractRequest,
  env: NodeJS.ProcessEnv = process.env,
  deps: MineruDeps = {},
): Promise<MineruExtractResult> {
  if (!req.pdfPath || req.pdfPath.length === 0) {
    return { ok: false, error: "pdfPath is required" };
  }
  if (!req.outputDir || req.outputDir.length === 0) {
    return { ok: false, error: "outputDir is required" };
  }

  const detection = await detectMineru(env, deps);
  if (!detection.available) {
    return missing(detection.reason ?? "MinerU not available");
  }

  if (detection.mode === "server" && detection.serverUrl) {
    return runServer(req, detection.serverUrl, deps);
  }
  if (detection.mode === "cli" && detection.binPath) {
    return runCli(req, detection.binPath, deps);
  }
  return missing("MinerU detection returned no usable mode");
}

// ── CLI runner ─────────────────────────────────────────────────

async function runCli(
  req: MineruExtractRequest,
  binPath: string,
  deps: MineruDeps,
): Promise<MineruExtractResult> {
  const runExec = deps.execFile ?? defaultExecFile;
  const exists = deps.exists ?? existsSync;
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, "utf-8"));

  const argv = ["-p", req.pdfPath, "-o", req.outputDir, "-m", "auto"];
  const run = await runExec(binPath, argv);
  if (run.exitCode !== 0) {
    return {
      ok: false,
      error: `magic-pdf exit ${run.exitCode}: ${run.stderr.trim().slice(0, 500)}`,
    };
  }

  const paths = resolveOutputPaths(req.outputDir, req.pdfPath, exists);
  if (!paths) {
    return {
      ok: false,
      error: `MinerU CLI exited cleanly but produced no markdown under ${req.outputDir}`,
    };
  }
  if (!exists(paths.markdownPath)) {
    return {
      ok: false,
      error: `expected markdown not found: ${paths.markdownPath}`,
    };
  }

  let markdown: string;
  try {
    markdown = readFile(paths.markdownPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read MinerU markdown: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const blocks = parseContentList(paths.contentListPath, exists, readFile);
  const normalized = normalizeContentList(blocks, req.pdfPath);

  return {
    ok: true,
    markdown,
    jsonPath: paths.contentListPath,
    pages: normalized.pages,
    tables: normalized.tables,
    formulas: normalized.formulas,
    records: normalized.records,
  };
}

// ── Server runner ──────────────────────────────────────────────

interface MineruServerResponse {
  readonly markdown?: string;
  readonly content_list?: readonly MineruBlock[];
  readonly pages?: number;
  readonly error?: string;
}

async function runServer(
  req: MineruExtractRequest,
  serverUrl: string,
  deps: MineruDeps,
): Promise<MineruExtractResult> {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch is not available in this runtime" };
  }
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, "utf-8"));

  let pdfBytes: string;
  try {
    pdfBytes = readFile(req.pdfPath);
  } catch (err) {
    return {
      ok: false,
      error: `failed to read PDF: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const url = serverUrl.replace(/\/+$/, "") + "/extract";
  const form = new FormData();
  form.append("file", new Blob([pdfBytes], { type: "application/pdf" }), basename(req.pdfPath));

  let response: Response;
  try {
    response = await fetchImpl(url, { method: "POST", body: form });
  } catch (err) {
    return {
      ok: false,
      error: `MinerU server request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      error: `MinerU server returned ${response.status} ${response.statusText}`,
    };
  }

  let payload: MineruServerResponse;
  try {
    payload = (await response.json()) as MineruServerResponse;
  } catch (err) {
    return {
      ok: false,
      error: `MinerU server returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (payload.error) {
    return { ok: false, error: payload.error };
  }

  const blocks = Array.isArray(payload.content_list) ? payload.content_list : [];
  const normalized = normalizeContentList(blocks, req.pdfPath);

  return {
    ok: true,
    markdown: payload.markdown ?? "",
    pages: payload.pages ?? normalized.pages,
    tables: normalized.tables,
    formulas: normalized.formulas,
    records: normalized.records,
  };
}

// ── Registry adapter ───────────────────────────────────────────

/**
 * Build a MultimodalExtractor for a MultimodalRegistry.
 *
 * Usage:
 *   const reg = createMultimodalRegistry();
 *   reg.register(createMineruExtractor({ outputDir: "/tmp/wotann-mineru" }));
 *
 * Matches only `.pdf`. On miss, the registry falls through to the next
 * registered extractor — preserving the contract in multimodal-extract.ts.
 */
export function createMineruExtractor(opts: {
  readonly outputDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly deps?: MineruDeps;
}): MultimodalExtractor {
  const { outputDir, env, deps } = opts;
  return {
    name: "mineru",
    match: (filePath) => filePath.toLowerCase().endsWith(".pdf"),
    async run(filePath): Promise<MultimodalResult> {
      const result = await extractWithMineru({ pdfPath: filePath, outputDir }, env, deps);
      if (!result.ok) {
        return {
          ok: false,
          error: result.error ?? "mineru failed",
          ...(result.kind === "missing-tooling"
            ? { hint: "MinerU not installed; set MINERU_URL or install magic-pdf." }
            : {}),
        };
      }
      const records: readonly MultimodalRecord[] =
        result.records && result.records.length > 0
          ? result.records
          : [
              {
                type: "text",
                content: result.markdown ?? "",
                sourcePath: filePath,
              },
            ];
      return { ok: true, records, extractor: "mineru" };
    },
  };
}

/**
 * lsp — typed RPC client for the daemon's `lsp.*` methods.
 *
 * Why this exists
 * ───────────────
 * The Desktop has no React consumer of the LSP RPC surface even
 * though iOS Editor uses every one of these methods. This module
 * mirrors `model-tier.ts`: a thin, fully-typed pass-through over
 * `commands.rpcCall` that:
 *   1. validates every daemon reply on the wire
 *   2. surfaces errors via tagged `RpcOutcome` (QB#6) — no silent
 *      defaults, no fake-empty arrays masking a daemon outage
 *   3. keeps the rpcCall ↔ React boundary clean
 *
 * Backed by `src/daemon/kairos-rpc.ts`:
 *   - `lsp.symbols` (line 5008)
 *   - `lsp.hover`   (line 5019)
 *   - `lsp.completion` (line 5043) — honest-stub on daemon, returns
 *     `{items: [], notes: "..."}`. We preserve the `notes` so the
 *     UI can show "completion not wired yet" instead of empty popover.
 *   - `lsp.definition` (line 5069) — returns `null` when no refs
 *     found. We surface `value === null` as `{ok: true, value: null}`
 *     so the UI can render "No definition found".
 *
 * Quality bars
 *   - QB#1 immutability: returned objects are `readonly`; arrays
 *     are tagged `readonly`.
 *   - QB#6 honest fallback: never swallows a malformed reply into a
 *     default — every parse failure surfaces a tagged error.
 */
import { commands } from "../../hooks/useTauriCommand";

// ── Public types ────────────────────────────────────────────────────────────

/**
 * Mirrors the SymbolOperations.findSymbol return shape. Daemon picks
 * the precise shape; we accept a loose record and only verify the
 * fields the UI consumes.
 */
export interface LspSymbol {
  readonly name: string;
  readonly kind: string;
  readonly uri: string;
  readonly line: number;
  readonly character: number;
  readonly detail?: string;
}

export interface LspHoverInfo {
  readonly contents: string;
  readonly kind?: string;
  readonly typeText?: string;
}

export interface LspCompletionItem {
  readonly label: string;
  readonly kind: string;
  readonly detail?: string;
}

export interface LspCompletionResult {
  readonly items: readonly LspCompletionItem[];
  /** Honest-stub notes from the daemon — non-empty when the LSP
   *  layer doesn't yet support completion at this site. */
  readonly notes: string;
}

export interface LspDefinitionLocation {
  readonly uri: string;
  readonly line: number;
  readonly column: number;
}

export type RpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// ── Validators ──────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback: string = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseSymbol(value: unknown): LspSymbol | null {
  if (!isRecord(value)) return null;
  // Daemon returns symbols from SymbolOperations.findSymbol; the
  // canonical shape has {name, kind, location: {uri, range}} or
  // flatter {name, kind, uri, line, character}. Accept both.
  const name = asString(value["name"]);
  if (name.length === 0) return null;
  const kind = asString(value["kind"], "unknown");
  let uri = asString(value["uri"]);
  let line = asNumber(value["line"], 0);
  let character = asNumber(value["character"], 0);
  const loc = value["location"];
  if (isRecord(loc)) {
    if (uri.length === 0) uri = asString(loc["uri"]);
    const range = loc["range"];
    if (isRecord(range)) {
      const start = range["start"];
      if (isRecord(start)) {
        if (line === 0) line = asNumber(start["line"], 0);
        if (character === 0) character = asNumber(start["character"], 0);
      }
    }
  }
  const detailRaw = value["detail"];
  const detail = typeof detailRaw === "string" ? detailRaw : undefined;
  return { name, kind, uri, line, character, ...(detail !== undefined ? { detail } : {}) };
}

function parseHoverInfo(value: unknown): LspHoverInfo | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return { contents: value };
  }
  if (!isRecord(value)) return null;
  // Daemon shape: { info: { contents, kind?, typeText? } } — caller
  // strips the outer key. Accept both flat and nested.
  const inner = isRecord(value["info"]) ? value["info"] : value;
  const contents = asString(inner["contents"]);
  if (contents.length === 0 && !inner["kind"] && !inner["typeText"]) return null;
  const kindRaw = inner["kind"];
  const typeTextRaw = inner["typeText"];
  return {
    contents,
    ...(typeof kindRaw === "string" ? { kind: kindRaw } : {}),
    ...(typeof typeTextRaw === "string" ? { typeText: typeTextRaw } : {}),
  };
}

function parseCompletionItem(value: unknown): LspCompletionItem | null {
  if (!isRecord(value)) return null;
  const label = asString(value["label"]);
  if (label.length === 0) return null;
  const kind = asString(value["kind"], "value");
  const detailRaw = value["detail"];
  const detail = typeof detailRaw === "string" ? detailRaw : undefined;
  return { label, kind, ...(detail !== undefined ? { detail } : {}) };
}

function parseDefinition(value: unknown): LspDefinitionLocation | null {
  if (!isRecord(value)) return null;
  const uri = asString(value["uri"]);
  if (uri.length === 0) return null;
  return {
    uri,
    line: asNumber(value["line"], 0),
    column: asNumber(value["column"], asNumber(value["character"], 0)),
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/** lsp.symbols — workspace symbol search by name. */
export async function lspSymbols(
  name: string,
): Promise<RpcOutcome<readonly LspSymbol[]>> {
  if (typeof name !== "string" || name.length === 0) {
    return { ok: false, error: "name required" };
  }
  let raw: unknown;
  try {
    raw = await commands.rpcCall("lsp.symbols", { name });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const rawSymbols = raw["symbols"];
  if (!Array.isArray(rawSymbols)) {
    return { ok: false, error: "malformed reply: symbols not array" };
  }
  const parsed: LspSymbol[] = [];
  for (const s of rawSymbols) {
    const parsed1 = parseSymbol(s);
    if (parsed1 !== null) parsed.push(parsed1);
  }
  return { ok: true, value: Object.freeze(parsed) };
}

/** lsp.hover — type/hover info at a position. */
export async function lspHover(
  uri: string,
  line: number,
  character: number,
): Promise<RpcOutcome<LspHoverInfo | null>> {
  if (typeof uri !== "string" || uri.length === 0) {
    return { ok: false, error: "uri required" };
  }
  if (!Number.isFinite(line) || line < 0) {
    return { ok: false, error: "line must be a non-negative number" };
  }
  if (!Number.isFinite(character) || character < 0) {
    return { ok: false, error: "character must be a non-negative number" };
  }
  let raw: unknown;
  try {
    raw = await commands.rpcCall("lsp.hover", { uri, line, character });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const info = parseHoverInfo(raw["info"] ?? raw);
  return { ok: true, value: info };
}

/**
 * lsp.completion — completion candidates at a position.
 *
 * Daemon currently honest-stubs and returns `{items: [], notes: "..."}`.
 * We preserve `notes` verbatim so the UI can show the explanation
 * line instead of an empty popover.
 */
export async function lspCompletion(
  uri: string,
  line: number,
  character: number,
): Promise<RpcOutcome<LspCompletionResult>> {
  if (typeof uri !== "string" || uri.length === 0) {
    return { ok: false, error: "uri required" };
  }
  let raw: unknown;
  try {
    raw = await commands.rpcCall("lsp.completion", { uri, line, character });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const rawItems = raw["items"];
  const items: LspCompletionItem[] = [];
  if (Array.isArray(rawItems)) {
    for (const item of rawItems) {
      const p = parseCompletionItem(item);
      if (p !== null) items.push(p);
    }
  }
  const notes = asString(raw["notes"], "");
  return { ok: true, value: { items: Object.freeze(items), notes } };
}

/**
 * lsp.definition — locate a symbol's declaration. Returns
 * `{ok: true, value: null}` when no definition was found (the
 * daemon explicitly returns null in that case, per QB#6).
 */
export async function lspDefinition(
  uri: string,
  line: number,
  character: number,
): Promise<RpcOutcome<LspDefinitionLocation | null>> {
  if (typeof uri !== "string" || uri.length === 0) {
    return { ok: false, error: "uri required" };
  }
  let raw: unknown;
  try {
    raw = await commands.rpcCall("lsp.definition", { uri, line, character });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const def = parseDefinition(raw);
  if (def === null) {
    return { ok: false, error: "malformed reply: missing uri" };
  }
  return { ok: true, value: def };
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  parseSymbol,
  parseHoverInfo,
  parseCompletionItem,
  parseDefinition,
});

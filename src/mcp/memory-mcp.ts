/**
 * memory-mcp.ts — Codex-style "memory MCP" server tool surface.
 *
 * Ports the openai/codex/codex-rs/memories/mcp pattern: exposes WOTANN's
 * memory store as a filesystem-shaped MCP tool surface so any MCP-capable
 * client (Claude Code, Cline, Cursor, Zed, etc.) can read/write/list/delete
 * WOTANN memory entries through the same JSON-RPC wire it already speaks.
 *
 * Storage: append-only JSONL at `${WOTANN_HOME}/memory-mcp.jsonl`.
 * Each line is one entry: { id, ts, content, tags? }. Idempotency on `id`
 * is achieved via "last-write-wins" semantics — the latest line for a
 * given `id` is the canonical record; deletes are tombstones (entries
 * whose `content === null`). Compaction on read keeps the in-memory view
 * tombstone-free.
 *
 * Quality bars enforced:
 *   - QB#1 (immutable): all interface fields are `readonly`; results are
 *     constructed once and returned, never mutated in place.
 *   - QB#3 (honest): every public function returns a tagged
 *     `{ ok: true, ... } | { ok: false, error }` union; nothing throws
 *     across the public boundary.
 *   - QB#7 (stateless): the module holds no global state. Filesystem
 *     access is threaded through a `MemoryMcpFs` shim, which the caller
 *     constructs and passes per call. Tests inject `createMemoryMcpFs()`.
 *   - QB#11 (sibling-site): composes with `resolveWotannHomeSubdir` from
 *     `../utils/wotann-home.js` so the JSONL path honors `$WOTANN_HOME`
 *     identically to every other site (no parallel resolution rule).
 *   - QB#19 (zombie-free): every exported function is exercised by at
 *     least one test in `tests/mcp/memory-mcp.test.ts`.
 */

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// ── Public types ──────────────────────────────────────────────────────────

/**
 * One memory entry. Fields are readonly so callers cannot mutate the
 * value after the module hands it back (QB#1).
 */
export interface MemoryMcpEntry {
  readonly id: string;
  readonly ts: string;
  readonly content: string;
  readonly tags?: readonly string[];
}

/**
 * Internal on-disk record. Same shape as `MemoryMcpEntry` but `content`
 * may be `null` to mark a tombstone for deletion. Not exported — callers
 * never see tombstones because `compactRecords` strips them on read.
 */
interface StoredRecord {
  readonly id: string;
  readonly ts: string;
  readonly content: string | null;
  readonly tags?: readonly string[];
}

// Tagged union results — every public function returns one of these.

export type MemoryListResult =
  | {
      readonly ok: true;
      readonly entries: readonly MemoryMcpEntry[];
      /** Lines that failed to parse — surfaced for honest reporting (QB#3). */
      readonly malformed: readonly { readonly line: number; readonly reason: string }[];
    }
  | { readonly ok: false; readonly error: string };

export type MemoryReadResult =
  | { readonly ok: true; readonly entry: MemoryMcpEntry }
  | { readonly ok: false; readonly error: string; readonly notFound?: boolean };

export type MemoryWriteResult =
  | { readonly ok: true; readonly entry: MemoryMcpEntry; readonly replaced: boolean }
  | { readonly ok: false; readonly error: string };

export type MemoryDeleteResult =
  | { readonly ok: true; readonly deleted: boolean }
  | { readonly ok: false; readonly error: string };

// ── Filesystem shim ───────────────────────────────────────────────────────

/**
 * Test-injectable filesystem boundary. The real implementation routes to
 * `node:fs/promises`; tests pass an in-memory shim via
 * `createMemoryMcpFs()`. Keeping fs access behind one interface means the
 * module remains pure (QB#7) and tests never touch the disk.
 */
export interface MemoryMcpFs {
  readonly readFile: (path: string) => Promise<string | null>;
  readonly writeFile: (path: string, content: string) => Promise<void>;
  readonly appendFile: (path: string, content: string) => Promise<void>;
  readonly mkdirRecursive: (path: string) => Promise<void>;
}

/**
 * Build an in-memory `MemoryMcpFs` shim. Tests use this to avoid touching
 * the real filesystem; the optional `initial` map seeds path -> content
 * before the test runs.
 */
export function createMemoryMcpFs(initial?: Readonly<Record<string, string>>): MemoryMcpFs {
  const files = new Map<string, string>();
  if (initial) {
    for (const [path, content] of Object.entries(initial)) {
      files.set(path, content);
    }
  }
  return {
    async readFile(path) {
      return files.has(path) ? (files.get(path) as string) : null;
    },
    async writeFile(path, content) {
      files.set(path, content);
    },
    async appendFile(path, content) {
      const prev = files.get(path) ?? "";
      files.set(path, prev + content);
    },
    async mkdirRecursive(_path) {
      // In-memory shim has no directories; this is a no-op for parity
      // with the real fs.mkdir({ recursive: true }) call.
    },
  };
}

// ── Options ───────────────────────────────────────────────────────────────

/**
 * Common option fields shared across every public function. `fs` is the
 * filesystem shim; `path` overrides the default JSONL location (the
 * default uses `resolveWotannHomeSubdir("memory-mcp.jsonl")`, see QB#11).
 */
export interface MemoryMcpBaseOptions {
  readonly fs: MemoryMcpFs;
  readonly path?: string;
}

export interface MemoryListOptions extends MemoryMcpBaseOptions {
  readonly filter?: string;
  readonly limit?: number;
}

export interface MemoryReadOptions extends MemoryMcpBaseOptions {
  readonly id: string;
}

export interface MemoryWriteOptions extends MemoryMcpBaseOptions {
  readonly id: string;
  readonly content: string;
  readonly tags?: readonly string[];
  /** Optional clock injection; defaults to `() => new Date().toISOString()`. */
  readonly now?: () => string;
}

export interface MemoryDeleteOptions extends MemoryMcpBaseOptions {
  readonly id: string;
  readonly now?: () => string;
}

// ── Internal helpers ──────────────────────────────────────────────────────

/** Resolve the JSONL path from options or fall back to WOTANN_HOME. */
function resolvePath(opts: MemoryMcpBaseOptions): string {
  return opts.path ?? resolveWotannHomeSubdir("memory-mcp.jsonl");
}

/**
 * Parse the JSONL store. Returns the parsed records in file order plus
 * the indices/reasons of any malformed lines (skipped, not fatal — QB#3).
 */
function parseJsonl(raw: string): {
  readonly records: readonly StoredRecord[];
  readonly malformed: readonly { readonly line: number; readonly reason: string }[];
} {
  const records: StoredRecord[] = [];
  const malformed: { readonly line: number; readonly reason: string }[] = [];
  if (raw.length === 0) return { records, malformed };
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.length === 0) continue; // trailing newline or blank line
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      malformed.push({
        line: i + 1,
        reason: err instanceof Error ? err.message : "JSON parse failure",
      });
      continue;
    }
    if (parsed === null || typeof parsed !== "object") {
      malformed.push({ line: i + 1, reason: "record is not an object" });
      continue;
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.id !== "string" || obj.id.length === 0) {
      malformed.push({ line: i + 1, reason: "missing or empty id" });
      continue;
    }
    if (typeof obj.ts !== "string" || obj.ts.length === 0) {
      malformed.push({ line: i + 1, reason: "missing or empty ts" });
      continue;
    }
    const content = obj.content;
    if (content !== null && typeof content !== "string") {
      malformed.push({ line: i + 1, reason: "content must be string or null" });
      continue;
    }
    let tags: readonly string[] | undefined;
    if (obj.tags !== undefined) {
      if (!Array.isArray(obj.tags) || !obj.tags.every((t) => typeof t === "string")) {
        malformed.push({ line: i + 1, reason: "tags must be an array of strings" });
        continue;
      }
      tags = [...obj.tags];
    }
    const record: StoredRecord =
      tags !== undefined
        ? { id: obj.id, ts: obj.ts, content, tags }
        : { id: obj.id, ts: obj.ts, content };
    records.push(record);
  }
  return { records, malformed };
}

/**
 * Apply last-write-wins + tombstone semantics to a parsed record stream
 * and return only the live entries in insertion order (first appearance
 * wins for ordering; latest write wins for content).
 */
function compactRecords(records: readonly StoredRecord[]): readonly MemoryMcpEntry[] {
  const order: string[] = [];
  const latest = new Map<string, StoredRecord>();
  for (const rec of records) {
    if (!latest.has(rec.id)) order.push(rec.id);
    latest.set(rec.id, rec);
  }
  const live: MemoryMcpEntry[] = [];
  for (const id of order) {
    const rec = latest.get(id);
    if (rec === undefined || rec.content === null) continue;
    const entry: MemoryMcpEntry =
      rec.tags !== undefined
        ? { id: rec.id, ts: rec.ts, content: rec.content, tags: rec.tags }
        : { id: rec.id, ts: rec.ts, content: rec.content };
    live.push(entry);
  }
  return live;
}

/** Serialize a record to a single JSONL line (with trailing newline). */
function serializeRecord(rec: StoredRecord): string {
  const obj: Record<string, unknown> = {
    id: rec.id,
    ts: rec.ts,
    content: rec.content,
  };
  if (rec.tags !== undefined) obj.tags = rec.tags;
  return JSON.stringify(obj) + "\n";
}

/**
 * Read + parse the JSONL store. Returns null on read failure so callers
 * can return a tagged `{ ok: false }` rather than throwing (QB#3).
 */
async function loadAll(
  fs: MemoryMcpFs,
  path: string,
): Promise<
  | {
      readonly ok: true;
      readonly records: readonly StoredRecord[];
      readonly malformed: readonly { readonly line: number; readonly reason: string }[];
    }
  | { readonly ok: false; readonly error: string }
> {
  let raw: string | null;
  try {
    raw = await fs.readFile(path);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "read failed",
    };
  }
  // Empty file initialization — no records, no errors.
  if (raw === null || raw.length === 0) {
    return { ok: true, records: [], malformed: [] };
  }
  const { records, malformed } = parseJsonl(raw);
  return { ok: true, records, malformed };
}

// ── Public functions ──────────────────────────────────────────────────────

/**
 * List memory entries with optional substring filter and limit.
 * Filter matches against `id` and `content` (case-insensitive).
 */
export async function memoryList(opts: MemoryListOptions): Promise<MemoryListResult> {
  const path = resolvePath(opts);
  const loaded = await loadAll(opts.fs, path);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const live = compactRecords(loaded.records);
  const filter = opts.filter?.toLowerCase();
  const filtered: MemoryMcpEntry[] = [];
  for (const entry of live) {
    if (filter !== undefined && filter.length > 0) {
      const hay = (entry.id + "\n" + entry.content).toLowerCase();
      if (!hay.includes(filter)) continue;
    }
    filtered.push(entry);
  }
  const limit = typeof opts.limit === "number" && opts.limit >= 0 ? opts.limit : filtered.length;
  return {
    ok: true,
    entries: filtered.slice(0, limit),
    malformed: loaded.malformed,
  };
}

/** Read full content of a single memory entry by id. */
export async function memoryRead(opts: MemoryReadOptions): Promise<MemoryReadResult> {
  if (typeof opts.id !== "string" || opts.id.length === 0) {
    return { ok: false, error: "id is required" };
  }
  const path = resolvePath(opts);
  const loaded = await loadAll(opts.fs, path);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const live = compactRecords(loaded.records);
  for (const entry of live) {
    if (entry.id === opts.id) return { ok: true, entry };
  }
  return { ok: false, error: `entry not found: ${opts.id}`, notFound: true };
}

/**
 * Append a new memory entry. Idempotent on id — writing the same id again
 * replaces the prior content (last-write-wins). The append-only on-disk
 * format means we never rewrite the file; consolidation happens at read.
 */
export async function memoryWrite(opts: MemoryWriteOptions): Promise<MemoryWriteResult> {
  if (typeof opts.id !== "string" || opts.id.length === 0) {
    return { ok: false, error: "id is required" };
  }
  if (typeof opts.content !== "string") {
    return { ok: false, error: "content must be a string" };
  }
  const path = resolvePath(opts);
  const loaded = await loadAll(opts.fs, path);
  if (!loaded.ok) return { ok: false, error: loaded.error };

  const replaced = compactRecords(loaded.records).some((e) => e.id === opts.id);
  const ts = (opts.now ?? defaultNow)();
  const record: StoredRecord =
    opts.tags !== undefined
      ? { id: opts.id, ts, content: opts.content, tags: [...opts.tags] }
      : { id: opts.id, ts, content: opts.content };

  try {
    await opts.fs.mkdirRecursive(dirname(path));
    await opts.fs.appendFile(path, serializeRecord(record));
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "write failed",
    };
  }

  const entry: MemoryMcpEntry =
    record.tags !== undefined
      ? { id: record.id, ts: record.ts, content: opts.content, tags: record.tags }
      : { id: record.id, ts: record.ts, content: opts.content };
  return { ok: true, entry, replaced };
}

/**
 * Delete a memory entry by appending a tombstone. Returns `deleted: true`
 * when the entry existed before this call, `deleted: false` when the id
 * was already absent (idempotent — never errors on missing ids).
 */
export async function memoryDelete(opts: MemoryDeleteOptions): Promise<MemoryDeleteResult> {
  if (typeof opts.id !== "string" || opts.id.length === 0) {
    return { ok: false, error: "id is required" };
  }
  const path = resolvePath(opts);
  const loaded = await loadAll(opts.fs, path);
  if (!loaded.ok) return { ok: false, error: loaded.error };

  const existed = compactRecords(loaded.records).some((e) => e.id === opts.id);
  if (!existed) return { ok: true, deleted: false };

  const ts = (opts.now ?? defaultNow)();
  const tombstone: StoredRecord = { id: opts.id, ts, content: null };
  try {
    await opts.fs.mkdirRecursive(dirname(path));
    await opts.fs.appendFile(path, serializeRecord(tombstone));
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "write failed",
    };
  }
  return { ok: true, deleted: true };
}

// ── MCP tool descriptors ──────────────────────────────────────────────────

/**
 * Minimal MCP tool descriptor shape. Mirrors `McpToolDefinition` in
 * `mcp-server.ts` without importing it (avoids a circular surface).
 * Composition root maps these to the host adapter.
 */
export interface MemoryMcpToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
  };
}

/**
 * Build the 4 MCP tool descriptors that expose this module's surface to
 * an MCP host. Names use dot notation (`memory.list`, `memory.read`,
 * `memory.write`, `memory.delete`) to mirror the Codex pattern and stay
 * distinct from WOTANN's existing `memory_search` / `memory_save` tools
 * (which are underscore-named).
 */
export function buildMcpToolDefs(): readonly MemoryMcpToolDef[] {
  return [
    {
      name: "memory.list",
      description:
        "List WOTANN memory-MCP entries. Optional substring filter (matches id+content, case-insensitive) and result limit.",
      inputSchema: {
        type: "object",
        properties: {
          filter: { type: "string", description: "Substring filter (case-insensitive)." },
          limit: { type: "number", description: "Maximum entries to return." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "memory.read",
      description: "Read the full content of a single memory-MCP entry by id.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Entry id to read." },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      name: "memory.write",
      description:
        "Write a memory-MCP entry. Idempotent on id — writing the same id replaces prior content.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Entry id (idempotency key)." },
          content: { type: "string", description: "Entry content." },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Optional tags.",
          },
        },
        required: ["id", "content"],
        additionalProperties: false,
      },
    },
    {
      name: "memory.delete",
      description:
        "Delete a memory-MCP entry by id. Idempotent — succeeds with deleted=false when id was absent.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Entry id to delete." },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  ] as const;
}

// ── Tiny utilities (kept inline to avoid a sibling module just for path/dirname) ──

function dirname(p: string): string {
  // Handle both forward and backslash separators for cross-platform safety.
  const lastSlash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (lastSlash <= 0) return ".";
  return p.slice(0, lastSlash);
}

function defaultNow(): string {
  return new Date().toISOString();
}

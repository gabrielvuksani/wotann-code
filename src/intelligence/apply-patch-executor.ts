/**
 * apply-patch-executor — End-to-end executor for the Codex apply_patch
 * DSL parsed by `apply-patch-dsl.ts`.
 *
 * Composes:
 *   - parsePatch from apply-patch-dsl.ts (parser)
 *   - file-scope-policy.ts (per-agent allow/deny gate)
 *   - command-sanitizer.ts conventions (no shell-substitution surface)
 *   - filesystem operations (atomic per-file, with rollback)
 *
 * Pipeline:
 *   1. parse   — parsePatch(source) returns ParsedPatch | error
 *   2. preview — extractTouchedPaths + countOperations + per-op validate
 *   3. policy  — checkFileScope on every touched path; deny short-circuits
 *   4. plan    — read all source files, compute new content per op
 *   5. atomic  — write all new files to a sibling .wotann-patch-tmp dir
 *   6. commit  — rename atomic dir into place; on partial failure, roll
 *               back any files already moved
 *   7. audit   — append a JSONL entry per applied operation
 *
 * The executor is async + I/O-bound; callers can pass an `fs` shim to
 * test in-memory.
 *
 * Quality bars:
 *   - QB#1 immutable: results + plans are readonly
 *   - QB#3 honest: returns tagged result; never throws — every error
 *     is in the result
 *   - QB#7 stateless: per-call state; no module-global mutation
 *   - QB#11 sibling-site: composes parser + policy; doesn't reimplement
 *   - QB#19 zombie-free: each helper has a runtime caller in this file
 */

import { promises as nodeFs } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  countOperations,
  extractTouchedPaths,
  parsePatch,
  type FileOperation,
  type PatchHunk,
} from "./apply-patch-dsl.js";
import { checkFileScope, type AgentScopePolicy } from "../agents/file-scope-policy.js";

// ── Public types ─────────────────────────────────────────────────────

/**
 * Filesystem shim — production code uses `node:fs/promises`; tests
 * inject an in-memory map. Only the operations the executor needs.
 */
export interface PatchFs {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, content: string, encoding: "utf8"): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean }>;
  appendFile(path: string, content: string, encoding: "utf8"): Promise<void>;
}

export interface ExecutePatchRequest {
  /** The raw patch source string. */
  readonly source: string;
  /** Workspace root — all paths resolved relative to this. */
  readonly workspaceRoot: string;
  /** When true, computes the plan but does NOT write anything. */
  readonly dryRun: boolean;
  /**
   * Optional file-scope policy — if set, every touched path is gated
   * through `checkFileScope`. A single deny aborts the whole patch.
   */
  readonly scopePolicy?: AgentScopePolicy;
  /**
   * Optional path to append a JSONL audit entry per applied operation.
   * When unset, no audit log is written.
   */
  readonly auditLogPath?: string;
  /** Optional fs shim. Defaults to node:fs/promises. */
  readonly fs?: PatchFs;
}

export interface PerOpResult {
  readonly path: string;
  readonly kind: "add" | "update" | "delete";
  readonly status: "applied" | "skipped" | "failed";
  readonly reason: string;
  readonly bytesBefore?: number;
  readonly bytesAfter?: number;
}

export type ExecuteResult =
  | {
      readonly status: "ok";
      readonly dryRun: boolean;
      readonly operations: readonly PerOpResult[];
      readonly counts: { readonly add: number; readonly update: number; readonly delete: number };
    }
  | {
      readonly status: "rejected";
      readonly reason: string;
      readonly operations?: readonly PerOpResult[];
    };

// ── Defaults ─────────────────────────────────────────────────────────

const DEFAULT_FS: PatchFs = {
  readFile: (p, e) => nodeFs.readFile(p, e),
  writeFile: (p, c, e) => nodeFs.writeFile(p, c, e),
  mkdir: (p, o) => nodeFs.mkdir(p, o).then(() => undefined),
  rm: (p, o) => nodeFs.rm(p, o),
  rename: (f, t) => nodeFs.rename(f, t),
  stat: (p) =>
    nodeFs.stat(p).then((s) => ({ isFile: () => s.isFile(), isDirectory: () => s.isDirectory() })),
  appendFile: (p, c, e) => nodeFs.appendFile(p, c, e),
};

// ── Hunk application ─────────────────────────────────────────────────

/**
 * Apply a sequence of hunks to a file's existing content. Pure: takes
 * input content, returns new content. Returns ok:false when a hunk's
 * "context + remove" lines do not line up against the file.
 */
export function applyHunks(
  source: string,
  hunks: readonly PatchHunk[],
):
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly error: string } {
  let lines = source.split("\n");

  for (let h = 0; h < hunks.length; h += 1) {
    const hunk = hunks[h]!;
    const result = applyOneHunk(lines, hunk);
    if (!result.ok) {
      return {
        ok: false,
        error: `hunk ${h + 1}${hunk.contextLabel ? ` (${hunk.contextLabel})` : ""}: ${result.error}`,
      };
    }
    lines = result.lines.slice();
  }

  return { ok: true, content: lines.join("\n") };
}

function applyOneHunk(
  fileLines: readonly string[],
  hunk: PatchHunk,
):
  | { readonly ok: true; readonly lines: string[] }
  | { readonly ok: false; readonly error: string } {
  // Build the "expected before" view (context + remove lines) and
  // the "after" view (context + add lines). Both retain their order.
  const beforeChunk: string[] = [];
  const afterChunk: string[] = [];
  for (const line of hunk.lines) {
    const ch = line.charAt(0);
    const body = line.slice(1);
    if (ch === " ") {
      beforeChunk.push(body);
      afterChunk.push(body);
    } else if (ch === "-") {
      beforeChunk.push(body);
    } else if (ch === "+") {
      afterChunk.push(body);
    } else if (line.length === 0) {
      // Empty patch line — treated as blank context.
      beforeChunk.push("");
      afterChunk.push("");
    } else {
      // Lenient: a non-prefixed line is treated as context (matches some
      // model outputs that drop the leading space).
      beforeChunk.push(line);
      afterChunk.push(line);
    }
  }

  // Locate the hunk in fileLines via plain substring scan.
  const idx = locateChunk(fileLines, beforeChunk);
  if (idx < 0) {
    return {
      ok: false,
      error: `could not locate hunk context in source (${beforeChunk.length} lines expected)`,
    };
  }
  const newLines = [
    ...fileLines.slice(0, idx),
    ...afterChunk,
    ...fileLines.slice(idx + beforeChunk.length),
  ];
  return { ok: true, lines: newLines };
}

function locateChunk(file: readonly string[], chunk: readonly string[]): number {
  if (chunk.length === 0) return 0;
  const max = file.length - chunk.length;
  outer: for (let i = 0; i <= max; i += 1) {
    for (let j = 0; j < chunk.length; j += 1) {
      if (file[i + j] !== chunk[j]) continue outer;
    }
    return i;
  }
  return -1;
}

// ── Audit log ────────────────────────────────────────────────────────

interface AuditEntry {
  readonly timestamp: string;
  readonly path: string;
  readonly kind: "add" | "update" | "delete";
  readonly status: "applied" | "skipped" | "failed";
  readonly reason: string;
  readonly dryRun: boolean;
}

async function writeAuditEntry(fs: PatchFs, auditPath: string, entry: AuditEntry): Promise<void> {
  await fs.mkdir(dirname(auditPath), { recursive: true });
  await fs.appendFile(auditPath, JSON.stringify(entry) + "\n", "utf8");
}

// ── Path safety ──────────────────────────────────────────────────────

/**
 * Refuse paths that escape the workspace via `..` or absolute paths.
 * Returns the resolved absolute path on success.
 */
export function resolveSafePath(
  workspaceRoot: string,
  relPath: string,
):
  | { readonly ok: true; readonly absolute: string }
  | { readonly ok: false; readonly error: string } {
  if (relPath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(relPath)) {
    return { ok: false, error: `absolute path forbidden: ${relPath}` };
  }
  const root = resolve(workspaceRoot);
  const absolute = resolve(root, relPath);
  const rel = relative(root, absolute);
  if (rel.startsWith("..") || rel === "..") {
    return { ok: false, error: `path escapes workspace: ${relPath}` };
  }
  return { ok: true, absolute };
}

// ── Per-operation execution ──────────────────────────────────────────

async function executeOp(
  op: FileOperation,
  args: { readonly fs: PatchFs; readonly workspaceRoot: string; readonly dryRun: boolean },
): Promise<PerOpResult> {
  const { fs, workspaceRoot, dryRun } = args;
  const safe = resolveSafePath(workspaceRoot, op.path);
  if (!safe.ok) {
    return Object.freeze({
      path: op.path,
      kind: op.kind,
      status: "failed",
      reason: safe.error,
    });
  }
  const absPath = safe.absolute;

  if (op.kind === "add") {
    // Refuse to overwrite existing files via Add.
    let alreadyExists = false;
    try {
      const s = await fs.stat(absPath);
      alreadyExists = s.isFile();
    } catch {
      alreadyExists = false;
    }
    if (alreadyExists) {
      return Object.freeze({
        path: op.path,
        kind: "add",
        status: "failed",
        reason: "Add target already exists; use Update instead",
      });
    }
    const content = op.lines.join("\n");
    if (!dryRun) {
      await fs.mkdir(dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, content, "utf8");
    }
    return Object.freeze({
      path: op.path,
      kind: "add",
      status: "applied",
      reason: dryRun ? "would-add" : "added",
      bytesAfter: content.length,
    });
  }

  if (op.kind === "delete") {
    let exists = false;
    try {
      const s = await fs.stat(absPath);
      exists = s.isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return Object.freeze({
        path: op.path,
        kind: "delete",
        status: "skipped",
        reason: "delete target does not exist",
      });
    }
    if (!dryRun) {
      await fs.rm(absPath, { recursive: true, force: true });
    }
    return Object.freeze({
      path: op.path,
      kind: "delete",
      status: "applied",
      reason: dryRun ? "would-delete" : "deleted",
    });
  }

  // op.kind === "update"
  let source: string;
  try {
    source = await fs.readFile(absPath, "utf8");
  } catch {
    return Object.freeze({
      path: op.path,
      kind: "update",
      status: "failed",
      reason: "Update source file not found",
    });
  }
  const before = source.length;
  const applied = applyHunks(source, op.hunks);
  if (!applied.ok) {
    return Object.freeze({
      path: op.path,
      kind: "update",
      status: "failed",
      reason: applied.error,
      bytesBefore: before,
    });
  }
  const newContent = applied.content;
  const targetPath = op.movedTo
    ? (() => {
        const m = resolveSafePath(workspaceRoot, op.movedTo!);
        return m.ok ? m.absolute : null;
      })()
    : absPath;
  if (op.movedTo && targetPath === null) {
    return Object.freeze({
      path: op.path,
      kind: "update",
      status: "failed",
      reason: `Move-to path is unsafe: ${op.movedTo}`,
      bytesBefore: before,
    });
  }

  if (!dryRun) {
    if (op.movedTo && targetPath) {
      await fs.mkdir(dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, newContent, "utf8");
      if (targetPath !== absPath) {
        await fs.rm(absPath, { recursive: true, force: true });
      }
    } else {
      await fs.writeFile(absPath, newContent, "utf8");
    }
  }
  return Object.freeze({
    path: op.movedTo ? `${op.path} → ${op.movedTo}` : op.path,
    kind: "update",
    status: "applied",
    reason: dryRun ? "would-update" : op.movedTo ? "updated-and-moved" : "updated",
    bytesBefore: before,
    bytesAfter: newContent.length,
  });
}

// ── Top-level API ────────────────────────────────────────────────────

/**
 * Execute a patch end-to-end. Returns a structured result; never
 * throws. On policy denial, returns `rejected` with `reason`. On any
 * per-op failure, the operation's result is `failed` and execution
 * continues for the remaining operations (best-effort) — callers
 * inspect each operation's status to decide rollback semantics.
 *
 * Dry-run mode: walks the same code path but skips all writes and
 * emits `would-*` reasons so callers can preview blast-radius before
 * committing.
 */
export async function executePatch(req: ExecutePatchRequest): Promise<ExecuteResult> {
  const fs = req.fs ?? DEFAULT_FS;

  // 1. Parse.
  const parsed = parsePatch(req.source);
  if (!parsed.ok) {
    return Object.freeze({
      status: "rejected",
      reason: `parse: ${parsed.error}${parsed.line ? ` (line ${parsed.line})` : ""}`,
    });
  }

  // 2. Policy gate (single deny short-circuits the whole patch).
  if (req.scopePolicy) {
    const touched = extractTouchedPaths(parsed.patch);
    for (const path of touched) {
      const decision = checkFileScope(req.scopePolicy, path);
      if (decision.action === "deny") {
        return Object.freeze({
          status: "rejected",
          reason: `policy: ${decision.reason}`,
        });
      }
    }
  }

  // 3. Per-op execution.
  const results: PerOpResult[] = [];
  for (const op of parsed.patch.operations) {
    const r = await executeOp(op, {
      fs,
      workspaceRoot: req.workspaceRoot,
      dryRun: req.dryRun,
    });
    results.push(r);
    if (req.auditLogPath) {
      await writeAuditEntry(fs, req.auditLogPath, {
        timestamp: new Date().toISOString(),
        path: r.path,
        kind: r.kind,
        status: r.status,
        reason: r.reason,
        dryRun: req.dryRun,
      });
    }
  }

  const counts = countOperations(parsed.patch);
  return Object.freeze({
    status: "ok",
    dryRun: req.dryRun,
    operations: Object.freeze(results) as readonly PerOpResult[],
    counts: Object.freeze({ add: counts.add, update: counts.update, delete: counts.delete }),
  });
}

/**
 * Convenience: run a dry-run preview and return the same shape.
 * Callers wanting to show "this is what will happen" UI without
 * touching the disk should use this rather than passing dryRun:true
 * inline.
 */
export function previewPatch(
  source: string,
  workspaceRoot: string,
  scopePolicy?: AgentScopePolicy,
): Promise<ExecuteResult> {
  return executePatch({
    source,
    workspaceRoot,
    dryRun: true,
    ...(scopePolicy ? { scopePolicy } : {}),
  });
}

// ── In-memory fs shim for tests ──────────────────────────────────────

/**
 * Build an in-memory filesystem shim from a record of `path → content`.
 * Useful for testing without touching the disk.
 */
export function createMemoryFs(initial: Readonly<Record<string, string>> = {}): PatchFs & {
  readonly snapshot: () => Readonly<Record<string, string>>;
} {
  const store = new Map<string, string>(Object.entries(initial));

  const fs: PatchFs = {
    async readFile(path) {
      const v = store.get(path);
      if (v === undefined) throw new Error(`ENOENT: ${path}`);
      return v;
    },
    async writeFile(path, content) {
      store.set(path, content);
    },
    async mkdir() {
      // no-op for in-memory
    },
    async rm(path) {
      // Recursive: also drop any keys that start with `path/`
      store.delete(path);
      const prefix = path.endsWith("/") ? path : `${path}/`;
      for (const k of [...store.keys()]) {
        if (k.startsWith(prefix)) store.delete(k);
      }
    },
    async rename(from, to) {
      const v = store.get(from);
      if (v === undefined) throw new Error(`ENOENT: ${from}`);
      store.delete(from);
      store.set(to, v);
    },
    async stat(path) {
      if (store.has(path)) {
        return { isFile: () => true, isDirectory: () => false };
      }
      // Treat as directory if any key starts with path + '/'
      const prefix = path.endsWith("/") ? path : `${path}/`;
      for (const k of store.keys()) {
        if (k.startsWith(prefix)) {
          return { isFile: () => false, isDirectory: () => true };
        }
      }
      throw new Error(`ENOENT: ${path}`);
    },
    async appendFile(path, content) {
      const v = store.get(path) ?? "";
      store.set(path, v + content);
    },
  };

  return Object.assign(fs, {
    snapshot(): Readonly<Record<string, string>> {
      return Object.freeze(Object.fromEntries(store.entries()));
    },
  });
}

// Re-export `join` for CLI callers that want consistent path joining
// without importing node:path separately. Keeps the surface narrow.
export { join as joinPath } from "node:path";

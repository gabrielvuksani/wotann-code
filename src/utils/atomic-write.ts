/**
 * atomic-write — async write-temp-rename helper for crash-safe file writes.
 *
 * Ported from beads (steveyegge/beads) `cmd/bd/backup_export.go::atomicWriteFile`,
 * adapted to the Node fs/promises API and TS strict mode.
 *
 * Key differences from `src/utils/atomic-io.ts`:
 *   - This module is async-first (`fs/promises`) — beads' Go pattern is
 *     await-shaped on rename + sync, and the existing atomic-io is sync.
 *   - This module accepts a structured options object incl. `mode` and
 *     `fsync` toggles, matching beads' three-phase write→sync→rename.
 *   - `atomicWriteJson` uses `JSON.stringify(data, null, 2)` so callers
 *     don't have to pre-format. Matches beads' `MarshalIndent` shape.
 *
 * Pattern:
 *   1. write to `<path>.tmp.<random>`
 *   2. fsync the temp (when supported)
 *   3. rename → final path (atomic on the same filesystem)
 *   4. fsync the parent directory so the rename is durable when supported
 *
 * Cross-device renames: when `rename` returns EXDEV the target lives on
 * a different filesystem. We fall back to a copy + unlink. The copy is
 * NOT atomic on EXDEV — that's a hard limitation of POSIX. The fallback
 * is documented and tested.
 */

import { randomBytes } from "node:crypto";
import { copyFile, mkdir, rename, rm, unlink, open, type FileHandle } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";

// ── Public types ────────────────────────────────────────────

export interface AtomicWriteOptions {
  /** File mode for the rendered file (default 0o600). */
  readonly mode?: number;
  /** Ensure parent dir exists (default true). */
  readonly ensureDir?: boolean;
  /** Encoding for string contents. Ignored for Buffer / Uint8Array (default "utf-8"). */
  readonly encoding?: BufferEncoding;
  /**
   * Call fsync on the temp file before rename (default true). Disable for
   * tests where syncing is too slow.
   */
  readonly fsync?: boolean;
}

// ── Helpers ─────────────────────────────────────────────────

function tempName(target: string): string {
  // Pid + random + ms — collisions are functionally impossible.
  const rand = randomBytes(6).toString("hex");
  return `${target}.tmp.${process.pid}.${Date.now()}.${rand}`;
}

async function syncAndClose(fh: FileHandle): Promise<void> {
  try {
    await fh.sync();
  } catch {
    // Some filesystems / VM-shared mounts don't implement fsync; that's OK
    // — the rename still gives us atomic visibility of the final bytes.
  } finally {
    await fh.close();
  }
}

async function syncParentDirectoryBestEffort(path: string): Promise<void> {
  let fh: FileHandle | null = null;
  try {
    fh = await open(dirname(path), "r");
    await fh.sync();
  } catch {
    // Some filesystems and Windows hosts cannot fsync directories. The
    // rename still gives atomic visibility, but crash durability is weaker.
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Move `tmpPath` → `finalPath`, falling back to copy + unlink if the
 * filesystems are different (EXDEV). On the fallback path the target is
 * NOT visible until copy completes, but the operation itself is no longer
 * atomic — callers wanting hard atomicity must keep both files on the
 * same fs.
 */
async function moveOrCopy(tmpPath: string, finalPath: string): Promise<void> {
  // Windows can transiently surface EPERM / EBUSY from MoveFileEx when
  // another writer or a virus-scanner / search-indexer / antivirus
  // briefly opens the target during a concurrent atomic-write race.
  // Retry with bounded exponential backoff. Capped at ~120ms total so
  // a single-writer hot path stays effectively instant. POSIX never
  // hits this branch — rename(2) is genuinely atomic on overwrite.
  const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
  const BACKOFF_MS = [4, 8, 16, 32, 64];
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    try {
      await rename(tmpPath, finalPath);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EXDEV") break; // jump to cross-device fallback
      if (
        attempt < BACKOFF_MS.length &&
        code !== undefined &&
        TRANSIENT.has(code) &&
        process.platform === "win32"
      ) {
        await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt]));
        continue;
      }
      throw err;
    }
  }
  // Cross-device fallback. Copy first, then unlink the temp.
  await copyFile(tmpPath, finalPath);
  try {
    await unlink(tmpPath);
  } catch {
    // best-effort — caller already has the final file
  }
}

// ── Public API ─────────────────────────────────────────────

/**
 * Atomically write `contents` to `path`. Steps:
 *   1. Write to a temp sibling file.
 *   2. Fsync the temp (when enabled — default).
 *   3. Rename the temp to the final path.
 *   4. Fsync the parent directory when supported.
 *
 * Crash safety: if the process dies between steps 1 and 3, the original
 * `path` is left untouched. Stale temp files at `<path>.tmp.*` can be
 * swept on next run.
 */
export async function atomicWriteFile(
  path: string,
  contents: string | Buffer | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const ensureDir = options.ensureDir !== false;
  const mode = options.mode ?? 0o600;
  const encoding = options.encoding ?? "utf-8";
  const wantFsync = options.fsync !== false;

  if (ensureDir) {
    const dir = dirname(path);
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true });
    }
  }

  const tmpPath = tempName(path);
  const buffer =
    typeof contents === "string" ? Buffer.from(contents, encoding) : Buffer.from(contents);

  // Open with 'wx' so we never clobber an existing temp from another writer.
  let fh: FileHandle | null = null;
  try {
    fh = await open(tmpPath, "wx", mode);
    await fh.writeFile(buffer);
    if (wantFsync) {
      await syncAndClose(fh);
      fh = null;
    } else {
      await fh.close();
      fh = null;
    }
  } catch (err) {
    if (fh) {
      await fh.close().catch(() => undefined);
    }
    // best-effort cleanup of the temp
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }

  try {
    await moveOrCopy(tmpPath, path);
    await syncParentDirectoryBestEffort(path);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Convenience: serialise `data` as JSON (2-space indent) and atomic-write.
 * Matches beads' `MarshalIndent("", "  ")` defaults so a backed-up
 * state file from beads vs. wotann reads the same way.
 */
export async function atomicWriteJson(
  path: string,
  data: unknown,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  await atomicWriteFile(path, text, options);
}

// ── Test-only helpers (exported for unit tests) ────────────

/**
 * Generate a temp-file name without performing any IO. Exposed so tests
 * can verify naming conventions match beads' (".tmp.<pid>...").
 */
export function _tempNameForTesting(target: string): string {
  return tempName(target);
}

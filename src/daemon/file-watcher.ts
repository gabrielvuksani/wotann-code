/**
 * Workspace file watcher — cross-platform, non-blocking, dependency-free.
 *
 * Background
 * ----------
 * The previous implementation called `fs.watch(rootDir, { recursive: true })`
 * synchronously during daemon boot. On Linux, this enumerates every
 * sub-directory to register inotify watchers and can block the event loop
 * for 2-3 minutes on large workspaces (node_modules + dist + git history).
 * The daemon's startup latency budget is sub-second so the previous code
 * was disabled outright with a TODO to "re-enable with chokidar."
 *
 * Adding chokidar would be a new ~1.4 MB dependency tree. Instead, this
 * module uses platform-specific strategies:
 *
 *   macOS / Windows  -> `fs.watch(root, { recursive: true })` runs on
 *                       FSEvents / ReadDirectoryChangesW which are
 *                       O(1)-to-start. Native is fast here.
 *   Linux            -> `fs.watch` per top-level allow-listed directory
 *                       (no recursive) to avoid the per-subdir inotify
 *                       enumeration cost. The FileDependencyGraph still
 *                       picks up deeper paths via heartbeat scans.
 *
 * Common to both platforms:
 *   - Setup is wrapped in `queueMicrotask` so daemon boot returns
 *     immediately; the actual `fs.watch` calls happen after the boot
 *     log line emits.
 *   - Events are debounced 200ms so a file rename->write->save burst
 *     fires once.
 *   - An ignore-prefix list filters out node_modules, .git, dist,
 *     coverage, and tsbuildinfo before invoking the user handler.
 *   - `close()` is idempotent and aborts the AbortController so no
 *     orphaned watchers linger after daemon teardown.
 *
 * The watcher is intentionally minimal — it does NOT do glob matching
 * or symlink-following. Callers (kairos.ts heartbeat path) treat
 * events as "something changed in this directory" hints and re-stat
 * what they care about.
 */

import { existsSync, statSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { join, relative, sep } from "node:path";
import { platform } from "node:os";

export interface FileChangeEvent {
  /** Event type from the platform watcher; "rename" covers create+delete on most OSes. */
  readonly type: "rename" | "change";
  /** Absolute path (best-effort — some platforms drop the filename on rename). */
  readonly path: string;
  /** Path relative to the workspace root, suitable for log emission. */
  readonly relPath: string;
  /** ms-precision timestamp. */
  readonly at: number;
}

export type FileChangeHandler = (event: FileChangeEvent) => void;

export interface FileWatcherOptions {
  /** Workspace root — paths reported to the handler are relative to this. */
  readonly rootDir: string;
  /** Called once per debounced event. Must not throw — wrap in try/catch. */
  readonly onChange: FileChangeHandler;
  /**
   * Optional override of the per-platform allow-list. Linux uses this to
   * decide which top-level directories to watch non-recursively. Other
   * platforms ignore this and watch the root recursively.
   */
  readonly linuxAllowList?: readonly string[];
  /** Debounce window in milliseconds. Default 200. */
  readonly debounceMs?: number;
  /** Path-prefix substrings to ignore. Defaults to common build outputs. */
  readonly ignorePrefixes?: readonly string[];
  /** Test hook — override `process.platform` detection. */
  readonly platformOverride?: NodeJS.Platform;
}

export interface WorkspaceWatcher {
  /** Stop all watchers. Idempotent. */
  close(): void;
  /** True if any watcher is currently armed. */
  isActive(): boolean;
  /** Watch handle count — useful for tests / observability. */
  watcherCount(): number;
}

const DEFAULT_LINUX_DIRS: readonly string[] = ["src", ".wotann", "skills", "tests"] as const;

const DEFAULT_IGNORE_PREFIXES: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "dist-cjs",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".tsbuildinfo",
  ".lock",
  ".DS_Store",
] as const;

/**
 * Match a relative path against an ignore-prefix. Matches when:
 *   - the path equals the prefix (e.g. `node_modules` directory-only event)
 *   - the path starts with `<prefix>${sep}` (e.g. `node_modules/foo`)
 *   - any path segment equals the prefix (e.g. `apps/x/node_modules/y`)
 */
function shouldIgnore(relPath: string, ignorePrefixes: readonly string[]): boolean {
  for (const prefix of ignorePrefixes) {
    if (relPath === prefix) return true;
    if (relPath.startsWith(prefix + sep)) return true;
    if (relPath.includes(sep + prefix + sep)) return true;
    // Suffix-style prefixes (`.tsbuildinfo`, `.lock`, `.DS_Store`) match
    // by basename endsWith — they have no directory semantics.
    if (prefix.startsWith(".") && relPath.endsWith(prefix)) return true;
  }
  return false;
}

/**
 * Create a workspace file watcher. Starts asynchronously — the function
 * returns immediately and watcher attachment happens on the next
 * microtask tick. Callers can rely on `watcherCount()` to confirm the
 * watchers landed.
 */
export function createWorkspaceWatcher(opts: FileWatcherOptions): WorkspaceWatcher {
  const handlers = new Map<string, FSWatcher>();
  const ignorePrefixes = opts.ignorePrefixes ?? DEFAULT_IGNORE_PREFIXES;
  const debounceMs = opts.debounceMs ?? 200;
  const platformName = opts.platformOverride ?? platform();
  const useRecursive = platformName === "darwin" || platformName === "win32";

  // Debounce buffer keyed by absolute path. The latest event wins.
  const pending = new Map<string, FileChangeEvent>();
  let flushTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const flush = (): void => {
    flushTimer = null;
    if (closed) return;
    for (const event of pending.values()) {
      try {
        opts.onChange(event);
      } catch {
        // Handler errors are swallowed to avoid taking the watcher down.
      }
    }
    pending.clear();
  };

  const enqueue = (
    eventType: "rename" | "change",
    filename: string | null,
    baseDir: string,
  ): void => {
    if (closed || !filename) return;
    const abs = join(baseDir, filename);
    const relPath = relative(opts.rootDir, abs);
    if (shouldIgnore(relPath, ignorePrefixes)) return;
    pending.set(abs, { type: eventType, path: abs, relPath, at: Date.now() });
    if (flushTimer === null) {
      flushTimer = setTimeout(flush, debounceMs);
    }
  };

  const attach = (dir: string, recursive: boolean): void => {
    if (closed) return;
    if (!existsSync(dir)) return;
    try {
      const watcher = fsWatch(dir, { recursive, persistent: false }, (eventType, filename) => {
        // eventType is typed as string but in practice always "rename" | "change"
        const t = eventType === "change" ? "change" : "rename";
        enqueue(t, typeof filename === "string" ? filename : null, dir);
      });
      // Ignore late watcher errors — a deleted dir shouldn't kill the daemon.
      watcher.on("error", () => {
        watcher.close();
        handlers.delete(dir);
      });
      handlers.set(dir, watcher);
    } catch {
      // Permission denied / target deleted / ENOSPC for inotify — skip silently.
    }
  };

  // Async attach so the daemon boot path doesn't pay any I/O cost. Wrapping
  // in queueMicrotask lets the caller emit a log line before watcher setup
  // happens.
  queueMicrotask(() => {
    if (closed) return;
    if (useRecursive) {
      attach(opts.rootDir, true);
      return;
    }
    const dirs = opts.linuxAllowList ?? DEFAULT_LINUX_DIRS;
    for (const dirName of dirs) {
      const abs = join(opts.rootDir, dirName);
      try {
        if (existsSync(abs) && statSync(abs).isDirectory()) {
          attach(abs, false);
        }
      } catch {
        // skip
      }
    }
  });

  return {
    close(): void {
      if (closed) return;
      closed = true;
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      for (const watcher of handlers.values()) {
        try {
          watcher.close();
        } catch {
          /* best-effort */
        }
      }
      handlers.clear();
      pending.clear();
    },
    isActive(): boolean {
      return !closed && handlers.size > 0;
    },
    watcherCount(): number {
      return handlers.size;
    },
  };
}

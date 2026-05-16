/**
 * Workspace pack — ported from UI-TARS-desktop's `workspace-pack.ts`
 * (multimodal/tarko/context-engineer/src/node/workspace-pack.ts).
 *
 * WHAT: Recursive workspace packer for LLM consumption. Walks a directory
 *   tree, skips binary extensions and ignored directories, reads each
 *   eligible file in parallel, deduplicates, enforces per-file and total
 *   byte caps, and produces a single markdown-formatted string.
 *
 * WHY: When prompting an LLM with a workspace as context, naïve serialization
 *   (a recursive `cat` over the tree) explodes on `node_modules`, binaries,
 *   and oversize files.
 *   This packer applies the same filters the upstream pattern uses while
 *   keeping the output deterministic (sorted by relative path) so the
 *   prefix cache survives across repeated calls.
 *
 * WHERE: Use from any tool that needs to hand the model a workspace
 *   snapshot — context priming, code search corpora, "review this folder"
 *   flows. The result is immutable and safe to cache on disk.
 *
 * HOW: Pipeline is:
 *   1. Walk the tree breadth-first with depth limit, collecting files
 *      that pass the binary-extension and ignored-dir filters.
 *   2. Dedupe absolute paths (in case of overlapping inputs).
 *   3. Read all files in parallel (`Promise.all`).
 *   4. Enforce per-file size cap (emit `... (truncated)` marker on hit).
 *   5. Enforce total-bytes cap (stop adding files once the total ceiling
 *      is reached; set `truncated: true`).
 *   6. Render each file as `## <relpath>\n\n<content>\n\n`.
 *
 * This port simplifies the upstream by:
 *   - Dropping XML/`<directory>` framing in favour of plain markdown
 *     headings (more cache-friendly with chat models).
 *   - Adding `maxTotalBytes` enforcement (upstream had per-file only).
 *   - Skipping magic-byte sniffing — the extension filter covers the
 *     overwhelming majority of binaries we care about, and the cost of
 *     reading every file's prefix to sniff it is not worth the marginal
 *     accuracy on a workspace packer.
 *
 * Output format example:
 *
 *     ## src/index.ts
 *
 *     export function main() { ... }
 *
 *     ## src/lib/helper.ts
 *
 *     export const ANSWER = 42;
 */

import { stat, readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";

/**
 * Options for `packWorkspace`.
 *
 * All fields are optional; sensible defaults are applied for missing fields.
 * Use `readonly` arrays so callers can pass frozen defaults safely.
 */
export interface WorkspacePackOptions {
  /** Maximum recursion depth. Default: 8. */
  readonly maxDepth?: number;
  /** Per-file byte cap. Files larger than this are truncated. Default: 1 MB. */
  readonly maxBytesPerFile?: number;
  /** Total byte cap across the whole pack. Default: 8 MB. */
  readonly maxTotalBytes?: number;
  /** Lower-case extensions to skip (binary / asset files). */
  readonly skipExtensions?: readonly string[];
  /** Directory names to skip outright (build artefacts, vendor dirs). */
  readonly skipDirs?: readonly string[];
}

/**
 * Result of `packWorkspace`.
 *
 * `truncated` flips to `true` when either:
 *   - any individual file hit `maxBytesPerFile` (its body was replaced with
 *     a `... (truncated)` marker), or
 *   - the total pack reached `maxTotalBytes` (later files were skipped).
 */
export interface WorkspacePackResult {
  readonly content: string;
  readonly fileCount: number;
  readonly bytesRead: number;
  readonly truncated: boolean;
}

/** Default binary / asset extensions to skip. Lower-case, dot-prefixed. */
export const DEFAULT_SKIP_EXTENSIONS: readonly string[] = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".bin",
  ".exe",
  ".so",
  ".dylib",
  ".dll",
  ".node",
  ".wasm",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".ico",
];

/** Default directories to skip. */
export const DEFAULT_SKIP_DIRS: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "dist-cjs",
  ".next",
  ".turbo",
  "target",
  "build",
  ".venv",
  "__pycache__",
];

const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_BYTES_PER_FILE = 1_048_576; // 1 MB
const DEFAULT_MAX_TOTAL_BYTES = 8_388_608; // 8 MB

interface ResolvedOptions {
  readonly maxDepth: number;
  readonly maxBytesPerFile: number;
  readonly maxTotalBytes: number;
  readonly skipExtensions: ReadonlySet<string>;
  readonly skipDirs: ReadonlySet<string>;
}

function resolveOptions(options: WorkspacePackOptions | undefined): ResolvedOptions {
  const skipExtensions = new Set<string>(
    (options?.skipExtensions ?? DEFAULT_SKIP_EXTENSIONS).map((ext) => ext.toLowerCase()),
  );
  const skipDirs = new Set<string>(options?.skipDirs ?? DEFAULT_SKIP_DIRS);
  return {
    maxDepth: options?.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxBytesPerFile: options?.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE,
    maxTotalBytes: options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    skipExtensions,
    skipDirs,
  };
}

/**
 * Walk `rootPath` recursively, returning absolute paths to every file that
 * passes the binary-extension and ignored-dir filters.
 *
 * Depth-bounded by `opts.maxDepth`. Errors from `readdir` (permission denied,
 * symlink loops with broken targets, etc.) are swallowed per-directory so a
 * single broken subtree doesn't abort the whole pack.
 */
async function collectFilePaths(
  rootPath: string,
  opts: ResolvedOptions,
): Promise<readonly string[]> {
  const acc: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > opts.maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (opts.skipDirs.has(entry.name)) continue;
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (opts.skipExtensions.has(ext)) continue;
        acc.push(fullPath);
      }
    }
  }

  // Handle the case where rootPath is itself a file rather than a directory.
  try {
    const rootStat = await stat(rootPath);
    if (rootStat.isFile()) {
      const ext = extname(rootPath).toLowerCase();
      if (!opts.skipExtensions.has(ext)) acc.push(rootPath);
    } else if (rootStat.isDirectory()) {
      await walk(rootPath, 0);
    }
  } catch {
    return acc;
  }

  return acc;
}

interface ReadResult {
  readonly absPath: string;
  readonly body: string;
  readonly bytesRead: number;
  readonly fileTruncated: boolean;
}

async function readOne(absPath: string, opts: ResolvedOptions): Promise<ReadResult> {
  try {
    const st = await stat(absPath);
    const size = st.size;
    if (size > opts.maxBytesPerFile) {
      const buf = await readFile(absPath);
      const slice = buf.subarray(0, opts.maxBytesPerFile).toString("utf8");
      return {
        absPath,
        body: `${slice}\n... (truncated)`,
        bytesRead: opts.maxBytesPerFile,
        fileTruncated: true,
      };
    }
    const body = await readFile(absPath, "utf8");
    return {
      absPath,
      body,
      bytesRead: size,
      fileTruncated: false,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      absPath,
      body: `... (read error: ${msg})`,
      bytesRead: 0,
      fileTruncated: true,
    };
  }
}

/**
 * Pack a workspace directory into a single LLM-friendly markdown string.
 *
 * The returned `content` lists each included file in sorted (relative-path)
 * order with a `## <relpath>` heading followed by its contents. This is
 * deterministic across runs so the prefix cache stays warm.
 *
 * @param rootPath Absolute path to the workspace root (or a single file).
 * @param options  Optional caps and skip lists. Sensible defaults applied.
 */
export async function packWorkspace(
  rootPath: string,
  options?: WorkspacePackOptions,
): Promise<WorkspacePackResult> {
  const opts = resolveOptions(options);
  const filePaths = await collectFilePaths(rootPath, opts);

  // Dedup absolute paths (the walker shouldn't produce duplicates, but
  // defending against future callers that pass overlapping inputs).
  const uniquePaths = Array.from(new Set(filePaths)).sort();

  // Read all eligible files in parallel. Upstream's `Promise.all` is fine
  // for reasonable workspaces; for >10k files the caller should pre-filter.
  const reads = await Promise.all(uniquePaths.map((p) => readOne(p, opts)));

  const sections: string[] = [];
  let bytesRead = 0;
  let fileCount = 0;
  let truncated = false;

  for (const r of reads) {
    if (bytesRead + r.bytesRead > opts.maxTotalBytes) {
      truncated = true;
      break;
    }
    // Emit POSIX separators in the rendered markdown so the deterministic
    // output is identical across macOS/Linux/Windows. Filesystem APIs accept
    // forward slashes on Windows anyway — same convention as Vite/esbuild.
    const relRaw = relative(rootPath, r.absPath) || r.absPath;
    const rel = relRaw.replace(/\\/g, "/");
    sections.push(`## ${rel}\n\n${r.body}\n\n`);
    bytesRead += r.bytesRead;
    fileCount += 1;
    if (r.fileTruncated) truncated = true;
  }

  return {
    content: sections.join(""),
    fileCount,
    bytesRead,
    truncated,
  };
}

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { resolveWotannHome } from "../utils/wotann-home.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_SHADOW_EXCLUDES: readonly string[] = [
  ".git",
  ".wotann",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  ".gradle",
  ".venv",
  "venv",
  "__pycache__",
];

const LOCK_STALE_MS = 10 * 60_000;
const LOCK_WAIT_MS = 10_000;

export interface ShadowCheckpointOptions {
  readonly workspaceRoot: string;
  readonly label?: string;
  readonly wotannHome?: string;
  readonly excludes?: readonly string[];
  readonly now?: () => Date;
}

export interface ShadowCheckpointRecord {
  readonly id: string;
  readonly commit: string;
  readonly workspaceRoot: string;
  readonly workspaceId: string;
  readonly label: string;
  readonly createdAt: string;
  readonly fileCount: number;
  readonly excludes: readonly string[];
}

export interface ShadowCheckpointRollbackOptions {
  readonly workspaceRoot: string;
  readonly checkpoint: string;
  readonly confirmed: boolean;
  readonly dryRun?: boolean;
  readonly deleteExtra?: boolean;
  readonly force?: boolean;
  readonly wotannHome?: string;
  readonly excludes?: readonly string[];
  readonly now?: () => Date;
}

export interface ShadowCheckpointRollbackResult {
  readonly checkpoint: string;
  readonly safetyCheckpoint: ShadowCheckpointRecord;
  readonly dryRun: boolean;
  readonly changed: readonly ShadowCheckpointChange[];
  readonly deleted: readonly string[];
}

export interface ShadowCheckpointChange {
  readonly status: string;
  readonly path: string;
}

interface ShadowPaths {
  readonly root: string;
  readonly gitDir: string;
  readonly metaDir: string;
  readonly lockPath: string;
}

export async function createShadowCheckpoint(
  options: ShadowCheckpointOptions,
): Promise<ShadowCheckpointRecord> {
  const workspaceRoot = resolve(options.workspaceRoot);
  const workspaceId = await ensureWorkspaceId(workspaceRoot);
  const paths = shadowPaths(workspaceId, options.wotannHome);
  const excludes = normalizeExcludes(options.excludes);
  const createdAt = (options.now ?? (() => new Date()))().toISOString();
  const label = sanitizeLabel(options.label ?? "manual checkpoint");

  await mkdir(paths.metaDir, { recursive: true, mode: 0o700 });
  await ensureShadowGit(paths);

  return withShadowLock(paths.lockPath, async () => {
    const pathspec = buildPathspec(excludes);
    await git(paths, workspaceRoot, ["add", "-A", "--", ".", ...pathspec]);
    await git(paths, workspaceRoot, [
      "-c",
      "user.name=WOTANN",
      "-c",
      "user.email=wotann@local",
      "commit",
      "--allow-empty",
      "-m",
      label,
    ]);
    const commit = (await git(paths, workspaceRoot, ["rev-parse", "HEAD"])).stdout.trim();
    const files = await listCommitFiles(paths, workspaceRoot, commit);
    const record: ShadowCheckpointRecord = {
      id: commit.slice(0, 12),
      commit,
      workspaceRoot,
      workspaceId,
      label,
      createdAt,
      fileCount: files.length,
      excludes,
    };
    await writeFile(join(paths.metaDir, `${commit}.json`), JSON.stringify(record, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    return record;
  });
}

export async function rollbackShadowCheckpoint(
  options: ShadowCheckpointRollbackOptions,
): Promise<ShadowCheckpointRollbackResult> {
  if (!options.confirmed) {
    throw new Error("rollbackShadowCheckpoint: confirmation required");
  }

  const workspaceRoot = resolve(options.workspaceRoot);
  const workspaceId = await ensureWorkspaceId(workspaceRoot);
  const paths = shadowPaths(workspaceId, options.wotannHome);
  const target = options.checkpoint;
  await ensureShadowGit(paths);
  const safetyCheckpoint = await createShadowCheckpoint({
    workspaceRoot,
    wotannHome: options.wotannHome,
    excludes: options.excludes,
    label: `pre-rollback safety for ${target.slice(0, 12)}`,
    now: options.now,
  });

  return withShadowLock(paths.lockPath, async () => {
    await assertCommitExists(paths, workspaceRoot, target);
    const changed = await diffShadowCheckpoints(paths, workspaceRoot, safetyCheckpoint.commit, target);
    const deleted = options.deleteExtra === true
      ? await computeDeletedManagedPaths(paths, workspaceRoot, safetyCheckpoint.commit, target)
      : [];

    if (options.dryRun === true) {
      return { checkpoint: target, safetyCheckpoint, dryRun: true, changed, deleted };
    }

    if (deleted.length > 0 && options.force !== true) {
      throw new Error(
        `rollbackShadowCheckpoint: ${deleted.length} managed file(s) would be deleted; rerun with force=true after reviewing dryRun`,
      );
    }

    await git(paths, workspaceRoot, ["checkout", target, "--", "."]);
    for (const rel of deleted) {
      await rm(resolveManagedPath(workspaceRoot, rel), { force: true });
    }

    return { checkpoint: target, safetyCheckpoint, dryRun: false, changed, deleted };
  });
}

export async function listShadowCheckpoints(options: {
  readonly workspaceRoot: string;
  readonly wotannHome?: string;
  readonly limit?: number;
}): Promise<readonly ShadowCheckpointRecord[]> {
  const workspaceRoot = resolve(options.workspaceRoot);
  const workspaceId = await ensureWorkspaceId(workspaceRoot);
  const paths = shadowPaths(workspaceId, options.wotannHome);
  await ensureShadowGit(paths);
  const out = await git(paths, workspaceRoot, [
    "log",
    `--max-count=${options.limit ?? 20}`,
    "--format=%H",
  ]);
  const commits = out.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  const records: ShadowCheckpointRecord[] = [];
  for (const commit of commits) {
    const record = await readCheckpointRecord(paths, commit);
    if (record) records.push(record);
  }
  return records;
}

export async function diffShadowCheckpoints(
  paths: ShadowPaths,
  workspaceRoot: string,
  fromCommit: string,
  toCommit: string,
): Promise<readonly ShadowCheckpointChange[]> {
  const out = await git(paths, workspaceRoot, ["diff", "--name-status", fromCommit, toCommit, "--"]);
  return out.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split(/\s+/);
      return { status: status ?? "?", path: rest.join(" ") };
    });
}

async function ensureWorkspaceId(workspaceRoot: string): Promise<string> {
  const markerDir = join(workspaceRoot, ".wotann");
  const markerPath = join(markerDir, "workspace-id");
  try {
    const existing = (await readFile(markerPath, "utf-8")).trim();
    if (/^[a-f0-9]{16,64}$/.test(existing)) return existing;
  } catch {
    // Missing marker is expected for first use.
  }

  await mkdir(markerDir, { recursive: true, mode: 0o700 });
  const id = createHash("sha256")
    .update(`${normalize(workspaceRoot)}\0${randomUUID()}`)
    .digest("hex")
    .slice(0, 24);
  await writeFile(markerPath, `${id}\n`, { encoding: "utf-8", mode: 0o600 });
  return id;
}

function shadowPaths(workspaceId: string, wotannHome?: string): ShadowPaths {
  const root = join(wotannHome ?? resolveWotannHome(), "shadow-checkpoints", workspaceId);
  return {
    root,
    gitDir: join(root, "repo.git"),
    metaDir: join(root, "meta"),
    lockPath: join(root, "shadow.lock"),
  };
}

async function ensureShadowGit(paths: ShadowPaths): Promise<void> {
  await mkdir(paths.root, { recursive: true, mode: 0o700 });
  try {
    await access(join(paths.gitDir, "HEAD"), constants.R_OK);
    return;
  } catch {
    await execFileAsync("git", ["init", "--bare", paths.gitDir], { timeout: 10_000 });
  }
}

async function git(paths: ShadowPaths, workspaceRoot: string, args: readonly string[]) {
  return execFileAsync("git", [`--git-dir=${paths.gitDir}`, `--work-tree=${workspaceRoot}`, ...args], {
    cwd: workspaceRoot,
    timeout: 30_000,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function normalizeExcludes(excludes?: readonly string[]): readonly string[] {
  return [...new Set([...(excludes ?? DEFAULT_SHADOW_EXCLUDES)].map((entry) => entry.replaceAll("\\", "/")))];
}

function buildPathspec(excludes: readonly string[]): readonly string[] {
  return excludes.flatMap((entry) => [`:(exclude)${entry}`, `:(exclude)${entry}/**`]);
}

async function listCommitFiles(
  paths: ShadowPaths,
  workspaceRoot: string,
  commit: string,
): Promise<readonly string[]> {
  const out = await git(paths, workspaceRoot, ["ls-tree", "-r", "--name-only", commit]);
  return out.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

async function computeDeletedManagedPaths(
  paths: ShadowPaths,
  workspaceRoot: string,
  currentCommit: string,
  targetCommit: string,
): Promise<readonly string[]> {
  const current = new Set(await listCommitFiles(paths, workspaceRoot, currentCommit));
  const target = new Set(await listCommitFiles(paths, workspaceRoot, targetCommit));
  return [...current].filter((path) => !target.has(path)).sort();
}

async function assertCommitExists(
  paths: ShadowPaths,
  workspaceRoot: string,
  commit: string,
): Promise<void> {
  await git(paths, workspaceRoot, ["cat-file", "-e", `${commit}^{commit}`]);
}

async function readCheckpointRecord(
  paths: ShadowPaths,
  commit: string,
): Promise<ShadowCheckpointRecord | null> {
  try {
    return JSON.parse(await readFile(join(paths.metaDir, `${commit}.json`), "utf-8")) as ShadowCheckpointRecord;
  } catch {
    return null;
  }
}

async function withShadowLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      await handle.close();
      try {
        return await fn();
      } finally {
        await rm(lockPath, { force: true });
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      if (await isStaleLock(lockPath)) {
        await rm(lockPath, { force: true });
        continue;
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new Error(`shadow checkpoint lock timed out: ${lockPath}`);
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
  }
}

async function isStaleLock(lockPath: string): Promise<boolean> {
  try {
    const s = await stat(lockPath);
    return Date.now() - s.mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function sanitizeLabel(label: string): string {
  const trimmed = label.trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed.slice(0, 160) : "manual checkpoint";
}

function resolveManagedPath(workspaceRoot: string, rel: string): string {
  const normalized = rel.split("/").join(sep);
  const abs = resolve(workspaceRoot, normalized);
  const back = relative(workspaceRoot, abs);
  if (back.startsWith("..") || resolve(back) === back) {
    throw new Error(`managed path escapes workspace: ${rel}`);
  }
  return abs;
}

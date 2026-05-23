import { cpSync, existsSync, mkdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type SandboxManifestEntry =
  | {
      readonly type: "local_file";
      readonly source: string;
      readonly target: string;
    }
  | {
      readonly type: "dir";
      readonly source: string;
      readonly target: string;
      readonly readOnly?: boolean;
    }
  | {
      readonly type: "git_repo";
      readonly repo: string;
      readonly target: string;
      readonly ref?: string;
      readonly depth?: number;
    }
  | {
      readonly type: "archive";
      readonly source: string;
      readonly target: string;
      readonly stripComponents?: number;
    };

export interface SandboxManifest {
  readonly version: 1;
  readonly entries: readonly SandboxManifestEntry[];
}

export interface MaterializedManifestEntry {
  readonly type: SandboxManifestEntry["type"];
  readonly targetPath: string;
  readonly readOnly: boolean;
}

export interface MaterializeSandboxManifestResult {
  readonly root: string;
  readonly entries: readonly MaterializedManifestEntry[];
}

export function createSandboxManifest(
  entries: readonly SandboxManifestEntry[],
): SandboxManifest {
  validateManifest({ version: 1, entries });
  return { version: 1, entries: entries.map((entry) => ({ ...entry })) };
}

export function validateManifest(manifest: SandboxManifest): void {
  if (manifest.version !== 1) {
    throw new Error(`Unsupported sandbox manifest version: ${manifest.version}`);
  }
  const targets = new Set<string>();
  for (const [index, entry] of manifest.entries.entries()) {
    validateRelativeTarget(entry.target, `entries[${index}].target`);
    if (targets.has(entry.target)) {
      throw new Error(`Duplicate sandbox manifest target: ${entry.target}`);
    }
    targets.add(entry.target);
    if (entry.type === "git_repo") {
      if (!entry.repo) throw new Error(`entries[${index}].repo is required`);
      if (entry.depth !== undefined && (!Number.isInteger(entry.depth) || entry.depth <= 0)) {
        throw new Error(`entries[${index}].depth must be a positive integer`);
      }
      continue;
    }
    const source = "source" in entry ? entry.source : "";
    if (!source) throw new Error(`entries[${index}].source is required`);
    if (!existsSync(source)) {
      throw new Error(`entries[${index}].source does not exist: ${source}`);
    }
  }
}

export function materializeSandboxManifest(
  manifest: SandboxManifest,
  root: string,
): MaterializeSandboxManifestResult {
  validateManifest(manifest);
  const resolvedRoot = resolve(root);
  mkdirSync(resolvedRoot, { recursive: true });
  const entries: MaterializedManifestEntry[] = [];

  for (const entry of manifest.entries) {
    const targetPath = resolveInside(resolvedRoot, entry.target);
    mkdirSync(dirname(targetPath), { recursive: true });
    switch (entry.type) {
      case "local_file":
        assertFile(entry.source);
        cpSync(entry.source, targetPath);
        entries.push({ type: entry.type, targetPath, readOnly: true });
        break;
      case "dir":
        assertDirectory(entry.source);
        cpSync(entry.source, targetPath, { recursive: true });
        entries.push({ type: entry.type, targetPath, readOnly: entry.readOnly ?? false });
        break;
      case "git_repo":
        cloneGitRepo(entry, targetPath);
        entries.push({ type: entry.type, targetPath, readOnly: false });
        break;
      case "archive":
        mkdirSync(targetPath, { recursive: true });
        extractArchive(entry, targetPath);
        entries.push({ type: entry.type, targetPath, readOnly: false });
        break;
    }
  }

  return { root: resolvedRoot, entries };
}

function validateRelativeTarget(target: string, label: string): void {
  if (
    !target ||
    isAbsolute(target) ||
    target.includes("\0") ||
    target.split(/[\\/]+/).includes("..")
  ) {
    throw new Error(`${label} must be a relative sandbox path`);
  }
  const resolved = resolve("/", target);
  if (resolved === "/" || !resolved.startsWith("/")) {
    throw new Error(`${label} must resolve inside the sandbox root`);
  }
}

function resolveInside(root: string, target: string): string {
  const resolved = resolve(root, target);
  if (resolved !== root && !resolved.startsWith(`${root}/`)) {
    throw new Error(`Sandbox manifest target escapes root: ${target}`);
  }
  return resolved;
}

function assertFile(path: string): void {
  if (!statSync(path).isFile()) {
    throw new Error(`Expected file source: ${path}`);
  }
}

function assertDirectory(path: string): void {
  if (!statSync(path).isDirectory()) {
    throw new Error(`Expected directory source: ${path}`);
  }
}

function cloneGitRepo(entry: Extract<SandboxManifestEntry, { type: "git_repo" }>, targetPath: string): void {
  const args = ["clone"];
  if (entry.depth !== undefined) {
    args.push("--depth", String(entry.depth));
  }
  args.push(entry.repo, targetPath);
  execFileSync("git", args, { stdio: "pipe" });
  if (entry.ref) {
    execFileSync("git", ["-C", targetPath, "checkout", entry.ref], { stdio: "pipe" });
  }
}

function extractArchive(entry: Extract<SandboxManifestEntry, { type: "archive" }>, targetPath: string): void {
  const name = basename(entry.source).toLowerCase();
  if (name.endsWith(".tar") || name.endsWith(".tar.gz") || name.endsWith(".tgz")) {
    const args = ["-xf", entry.source, "-C", targetPath];
    if (entry.stripComponents !== undefined) {
      args.push(`--strip-components=${entry.stripComponents}`);
    }
    execFileSync("tar", args, { stdio: "pipe" });
    return;
  }
  if (name.endsWith(".zip")) {
    execFileSync("unzip", ["-q", entry.source, "-d", targetPath], { stdio: "pipe" });
    return;
  }
  throw new Error(`Unsupported archive type: ${entry.source}`);
}

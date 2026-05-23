/**
 * Named workspace resume.
 *
 * Stores `-w <name>` bindings in a small JSON index so repeated CLI starts
 * can jump back to the same project directory without relying on shell cwd.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

export interface WorkspaceResumeRecord {
  readonly name: string;
  readonly workspaceDir: string;
  readonly lastSessionId?: string;
  readonly updatedAt: string;
}

export interface WorkspaceResumeIndex {
  readonly version: 1;
  readonly workspaces: Readonly<Record<string, WorkspaceResumeRecord>>;
}

export interface ResolveWorkspaceResumeInput {
  readonly name?: string;
  readonly cwd: string;
  readonly storePath?: string;
}

export interface ResolveWorkspaceResumeResult {
  readonly workspaceDir: string;
  readonly name?: string;
  readonly created: boolean;
  readonly record?: WorkspaceResumeRecord;
}

export function defaultWorkspaceResumeStorePath(): string {
  return resolveWotannHomeSubdir("workspaces.json");
}

export function readWorkspaceResumeIndex(
  storePath = defaultWorkspaceResumeStorePath(),
): WorkspaceResumeIndex {
  if (!existsSync(storePath)) return { version: 1, workspaces: {} };
  const parsed = JSON.parse(readFileSync(storePath, "utf-8")) as unknown;
  if (!isWorkspaceResumeIndex(parsed)) {
    throw new Error(`invalid workspace resume index at ${storePath}`);
  }
  return parsed;
}

export function resolveWorkspaceResume(
  input: ResolveWorkspaceResumeInput,
): ResolveWorkspaceResumeResult {
  const name = input.name?.trim();
  if (!name) return { workspaceDir: resolve(input.cwd), created: false };
  validateWorkspaceName(name);
  const index = readWorkspaceResumeIndex(input.storePath);
  const existing = index.workspaces[name];
  if (existing) {
    return {
      workspaceDir: existing.workspaceDir,
      name,
      created: false,
      record: existing,
    };
  }
  const workspaceDir = resolve(input.cwd);
  const record = writeWorkspaceResumeRecord({
    name,
    workspaceDir,
    storePath: input.storePath,
  });
  return { workspaceDir, name, created: true, record };
}

export function writeWorkspaceResumeRecord(input: {
  readonly name: string;
  readonly workspaceDir: string;
  readonly lastSessionId?: string;
  readonly storePath?: string;
  readonly updatedAt?: string;
}): WorkspaceResumeRecord {
  const name = input.name.trim();
  validateWorkspaceName(name);
  const storePath = input.storePath ?? defaultWorkspaceResumeStorePath();
  const current = readWorkspaceResumeIndex(storePath);
  const record: WorkspaceResumeRecord = {
    name,
    workspaceDir: resolve(input.workspaceDir),
    ...(input.lastSessionId !== undefined ? { lastSessionId: input.lastSessionId } : {}),
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
  const next: WorkspaceResumeIndex = {
    version: 1,
    workspaces: {
      ...current.workspaces,
      [name]: record,
    },
  };
  writeFileAtomic(storePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return record;
}

export function validateWorkspaceName(name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) {
    throw new Error(
      `invalid workspace name "${name}" (use 1-64 chars: letters, digits, dot, underscore, hyphen)`,
    );
  }
}

function isWorkspaceResumeIndex(value: unknown): value is WorkspaceResumeIndex {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return obj["version"] === 1 && Boolean(obj["workspaces"]) && typeof obj["workspaces"] === "object";
}

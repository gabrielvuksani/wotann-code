/**
 * Skill lockfile — supply-chain record for installed skill bundles.
 *
 * Records SHA-256 hashes for every regular file in a skill directory plus
 * a deterministic bundle hash. The file lives beside the installed skills
 * directory so installers, CI, and desktop surfaces can verify provenance
 * without re-fetching the original source.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { writeFileAtomic } from "../utils/atomic-io.js";
import type { SkillInstallSource } from "./skill-installer-types.js";

export const SKILL_LOCKFILE_NAME = "wotann-skills.lock.json";
export const SKILL_LOCKFILE_VERSION = 1;

export interface SkillLockedFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface SkillLockEntry {
  readonly name: string;
  readonly description: string;
  readonly source: {
    readonly kind: SkillInstallSource["kind"];
    readonly url: string;
    readonly subdir?: string;
    readonly version?: string;
  };
  readonly installedPath: string;
  readonly skillFileSha256: string;
  readonly bundleSha256: string;
  readonly files: readonly SkillLockedFile[];
  readonly installedAt: string;
}

export interface SkillLockfile {
  readonly version: typeof SKILL_LOCKFILE_VERSION;
  readonly skills: Readonly<Record<string, SkillLockEntry>>;
}

export interface BuildSkillLockEntryInput {
  readonly name: string;
  readonly description: string;
  readonly bundleDir: string;
  readonly installedPath: string;
  readonly source: SkillInstallSource;
  readonly installedAt?: string;
}

export function lockfilePathForSkillsDir(skillsDir: string): string {
  return join(skillsDir, SKILL_LOCKFILE_NAME);
}

export function buildSkillLockEntry(input: BuildSkillLockEntryInput): SkillLockEntry {
  const files = hashBundleFiles(input.bundleDir);
  const skillFile = files.find((file) => file.path === "SKILL.md");
  if (!skillFile) {
    throw new Error(`cannot lock skill without SKILL.md in ${input.bundleDir}`);
  }

  return {
    name: input.name,
    description: input.description,
    source: {
      kind: input.source.kind,
      url: input.source.url,
      ...(input.source.subdir !== undefined ? { subdir: input.source.subdir } : {}),
      ...(input.source.version !== undefined ? { version: input.source.version } : {}),
    },
    installedPath: input.installedPath,
    skillFileSha256: skillFile.sha256,
    bundleSha256: hashBundleIndex(files),
    files,
    installedAt: input.installedAt ?? new Date().toISOString(),
  };
}

export function readSkillLockfile(path: string): SkillLockfile {
  if (!existsSync(path)) return { version: SKILL_LOCKFILE_VERSION, skills: {} };
  const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  if (!isSkillLockfile(parsed)) {
    throw new Error(`invalid skill lockfile at ${path}`);
  }
  return parsed;
}

export function upsertSkillLockEntry(path: string, entry: SkillLockEntry): SkillLockfile {
  const current = readSkillLockfile(path);
  const next: SkillLockfile = {
    version: SKILL_LOCKFILE_VERSION,
    skills: {
      ...current.skills,
      [entry.name]: entry,
    },
  };
  writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o644 });
  return next;
}

export function hashBundleFiles(bundleDir: string): readonly SkillLockedFile[] {
  const files: SkillLockedFile[] = [];
  collectRegularFiles(bundleDir, bundleDir, files);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function collectRegularFiles(root: string, dir: string, out: SkillLockedFile[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRegularFiles(root, abs, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const data = readFileSync(abs);
    out.push({
      path: normalizeRelativePath(relative(root, abs)),
      sha256: createHash("sha256").update(data).digest("hex"),
      bytes: statSync(abs).size,
    });
  }
}

function hashBundleIndex(files: readonly SkillLockedFile[]): string {
  const h = createHash("sha256");
  for (const file of files) {
    h.update(file.path);
    h.update("\0");
    h.update(String(file.bytes));
    h.update("\0");
    h.update(file.sha256);
    h.update("\n");
  }
  return h.digest("hex");
}

function normalizeRelativePath(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

function isSkillLockfile(value: unknown): value is SkillLockfile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return obj["version"] === SKILL_LOCKFILE_VERSION && isRecord(obj["skills"]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

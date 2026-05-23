/**
 * `installSkill` — the FOUNDATION for skill installation.
 *
 * Today WOTANN's `SkillRegistry.scanDirectory` reads SKILL.md files from
 * `~/.wotann/skills/` and `<cwd>/.wotann/skills/` but there is no
 * user-facing way to GET a new skill into those directories. This
 * module is the writer: it accepts a source (git URL, local path,
 * https tarball, or a reserved-for-later registry id) and lands a
 * valid skill bundle on disk so the loader can pick it up on next
 * scan.
 *
 * ── Scope (intentionally minimal — Round 1) ──────────────────────────
 *  ✓ Validate the source shape.
 *  ✓ Fetch / clone / copy / download into a temp staging directory.
 *  ✓ Resolve `<staging>/<subdir>?/SKILL.md` (or `<staging>/SKILL.md`).
 *  ✓ Parse the YAML frontmatter — reject if `name:` or `description:`
 *    is missing (QB#6 honest fallback; no silent "untitled skill" hack).
 *  ✓ Optional SHA-256 verification of SKILL.md content.
 *  ✓ Place the bundle at `<target>/<skill-name>/` — refuse to clobber
 *    unless `force === true`.
 *  ✓ Return a structured result (success/path/name/errors).
 *  ✓ Honest stub for `kind: "registry"` — returns an explicit "not
 *    yet supported" error (QB#6, QB#3).
 *
 * ── NOT in scope (next round) ────────────────────────────────────────
 *  ✗ `skills.install` RPC handler (main thread will wire it).
 *  ✗ Desktop / iOS / TUI surface wiring.
 *  ✗ A community skill index (mirrors `rules install`).
 *  ✗ SkillsGuard signature scan — the existing `SkillRegistry` already
 *    runs the guard on `registerFromFile`, so a malicious skill installed
 *    here would still be rejected on load. Re-scanning here would be a
 *    sibling-site (QB#11) duplication; we defer until the loader's
 *    guard becomes optional.
 *
 * ── WOTANN quality bars ──────────────────────────────────────────────
 *  - QB#1 immutability:   the result and all helper shapes are readonly;
 *                         we never mutate `source`, `options`, or `deps`.
 *  - QB#6 honest fallback: registry source returns an explicit error
 *                         rather than masking with a "coming soon"
 *                         success.
 *  - QB#7 per-call state:  every call constructs its own staging dir;
 *                         no module-level singletons / caches.
 *  - QB#13 env guard:     `deps` is the single injection surface; tests
 *                         pass mocks, production passes nothing.
 *  - QB#11 sibling sites: scanned for parallel "skill writer" sites —
 *                         this is the FIRST. `prompt-file-loader.ts`
 *                         only reads; `skill-source-adapter.ts` only
 *                         fetches metadata for browse/search.
 */

import { createHash } from "node:crypto";
import { join, basename, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { parse as parseYaml } from "yaml";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { SkillsGuard } from "../security/skills-guard.js";
import {
  buildSkillLockEntry,
  lockfilePathForSkillsDir,
  upsertSkillLockEntry,
} from "./skill-lockfile.js";

import type {
  SkillInstallSource,
  SkillInstallOptions,
  SkillInstallResult,
  SkillInstallerDeps,
  SpawnedProcess,
} from "./skill-installer-types.js";

export type { SkillInstallSource, SkillInstallOptions, SkillInstallResult, SkillInstallerDeps };

/**
 * Maximum bytes of an https archive payload we will read into memory.
 * Mirrors the existing `validateSkillFileSize` (256KB per file) at
 * ~16MB per archive — generous for skill bundles, tight enough to
 * reject a runaway/attack download.
 */
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;

/**
 * Install a skill from a remote/local source into the chosen target dir.
 *
 * Returns a structured result; never throws. Tests can match on
 * `result.success` and `result.errors[0]` to assert specific failure
 * modes.
 */
export async function installSkill(
  source: SkillInstallSource,
  options?: SkillInstallOptions,
  deps?: SkillInstallerDeps,
): Promise<SkillInstallResult> {
  const opts = normalizeOptions(options);
  const wiredDeps = await wireDeps(deps);

  // ── Source-kind dispatch ─────────────────────────────────────────
  let stagingDir: string;
  try {
    switch (source.kind) {
      case "registry":
        // QB#6 honest stub. We refuse to fake a marketplace.
        return failure(["registry source not yet supported — install via git/https/local for now"]);
      case "git":
        stagingDir = await stageFromGit(source, wiredDeps);
        break;
      case "local":
        stagingDir = await stageFromLocal(source, wiredDeps);
        break;
      case "https":
        stagingDir = await stageFromHttps(source, wiredDeps);
        break;
      default: {
        const _exhaustive: never = source.kind;
        return failure([`unknown source kind: ${String(_exhaustive)}`]);
      }
    }
  } catch (err) {
    return failure([`staging failed: ${errMessage(err)}`]);
  }

  // ── Resolve the skill bundle root inside staging ─────────────────
  const bundleDir = source.subdir ? join(stagingDir, source.subdir) : stagingDir;

  // ── Validate SKILL.md ────────────────────────────────────────────
  const skillFile = join(bundleDir, "SKILL.md");
  let content: string;
  try {
    content = await wiredDeps.fs.readFile(skillFile, "utf-8");
  } catch {
    return failure([`SKILL.md not found at ${skillFile}`]);
  }

  if (opts.verifyChecksum !== undefined) {
    const digest = createHash("sha256").update(content, "utf-8").digest("hex");
    if (digest.toLowerCase() !== opts.verifyChecksum.toLowerCase()) {
      return failure([`sha256 mismatch: expected ${opts.verifyChecksum}, got ${digest}`]);
    }
  }

  const meta = parseFrontmatter(content);
  if (!meta.ok) {
    return failure([`invalid SKILL.md: ${meta.error}`]);
  }
  const skillName = sanitizeSkillName(meta.name);
  if (!skillName) {
    return failure([`invalid SKILL.md: name "${meta.name}" reduces to empty`]);
  }

  const guard = new SkillsGuard();
  const scan = guard.scanPath(bundleDir, { source: source.url });
  if (!scan.safe) {
    return failure([
      `skill security scan blocked install: ${scan.installReason}`,
      ...scan.issues.slice(0, 5).map((issue) => `${issue.severity} ${issue.patternId} ${issue.file}:${issue.line} ${issue.description}`),
      ...(scan.issues.length > 5 ? [`...and ${scan.issues.length - 5} more finding(s)`] : []),
    ]);
  }

  // ── Pick the target dir ──────────────────────────────────────────
  const targetParent =
    opts.target === "workspace"
      ? wiredDeps.resolveWorkspaceSkillsDir()
      : wiredDeps.resolveUserSkillsDir();

  const destDir = join(targetParent, skillName);

  // ── Clobber check ────────────────────────────────────────────────
  const exists = await pathExists(wiredDeps.fs, destDir);
  if (exists && !opts.force) {
    return failure([
      `skill "${skillName}" already installed at ${destDir} (pass --force to overwrite)`,
    ]);
  }

  // ── Place the bundle ─────────────────────────────────────────────
  try {
    if (exists) {
      await wiredDeps.fs.rm(destDir, { recursive: true, force: true });
    }
    await wiredDeps.fs.mkdir(targetParent, { recursive: true });
    await wiredDeps.fs.cp(bundleDir, destDir, { recursive: true });
  } catch (err) {
    return failure([`failed to place bundle: ${errMessage(err)}`]);
  }

  let lockfilePath: string | undefined;
  if (opts.updateLockfile) {
    try {
      lockfilePath = resolve(lockfilePathForSkillsDir(targetParent));
      const entry = buildSkillLockEntry({
        name: skillName,
        description: meta.description,
        bundleDir: destDir,
        installedPath: resolve(destDir),
        source,
      });
      upsertSkillLockEntry(lockfilePath, entry);
    } catch (err) {
      return failure([`failed to update skill lockfile: ${errMessage(err)}`]);
    }
  }

  return {
    success: true,
    installedPath: resolve(destDir),
    skillName,
    ...(lockfilePath !== undefined ? { lockfilePath } : {}),
    errors: [],
  };
}

// ═══ Source handlers ══════════════════════════════════════════════════════

/**
 * Clone a git repo into a fresh staging dir and (optionally) check out
 * the requested version. Uses the injected `childProcess.spawn` so
 * tests can simulate clone failures without touching git.
 */
async function stageFromGit(source: SkillInstallSource, deps: WiredDeps): Promise<string> {
  if (!source.url || source.url.trim().length === 0) {
    throw new Error("git source: url is empty");
  }
  const staging = await makeStagingDir(deps.fs);

  await runProcess(deps, "git", ["clone", "--depth=1", source.url, staging]);

  if (source.version) {
    await runProcess(deps, "git", ["-C", staging, "fetch", "--depth=1", "origin", source.version]);
    await runProcess(deps, "git", ["-C", staging, "checkout", source.version]);
  }

  return staging;
}

/**
 * Copy a local path (file or directory) into a fresh staging dir.
 *
 * If the user points at a SKILL.md file directly, we stage its parent.
 * If they point at a directory, we copy the directory contents.
 */
async function stageFromLocal(source: SkillInstallSource, deps: WiredDeps): Promise<string> {
  if (!source.url) throw new Error("local source: url (path) is empty");
  const abs = isAbsolute(source.url) ? source.url : resolve(source.url);

  let stat;
  try {
    stat = await deps.fs.stat(abs);
  } catch (err) {
    throw new Error(`local source: ${errMessage(err)}`);
  }

  const staging = await makeStagingDir(deps.fs);
  if (stat.isDirectory()) {
    await deps.fs.cp(abs, staging, { recursive: true });
  } else {
    // A single file — assume the user pointed at SKILL.md.
    if (basename(abs) !== "SKILL.md") {
      throw new Error(
        `local source: file is not SKILL.md (got ${basename(abs)}); point at the bundle directory`,
      );
    }
    await deps.fs.copyFile(abs, join(staging, "SKILL.md"));
  }
  return staging;
}

/**
 * Download a tar.gz over HTTPS and extract it into a staging dir.
 *
 * We use Node's built-in `zlib.gunzipSync` + a minimal tar parser
 * because pulling in `tar` would inflate the bundle for an MVP. The
 * parser supports ustar (regular files + directories) which covers
 * 99% of real-world skill archives.
 */
async function stageFromHttps(source: SkillInstallSource, deps: WiredDeps): Promise<string> {
  if (!source.url.startsWith("https://")) {
    throw new Error("https source: url must start with https://");
  }
  const res = await deps.fetch(source.url);
  if (!res.ok) {
    throw new Error(`https fetch failed: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ARCHIVE_BYTES) {
    throw new Error(`https payload too large: ${buf.length} > ${MAX_ARCHIVE_BYTES}`);
  }

  const { gunzipSync } = await import("node:zlib");
  const tarBuf = isGzip(buf) ? gunzipSync(buf) : buf;

  const staging = await makeStagingDir(deps.fs);
  await extractTar(tarBuf, staging, deps);
  return staging;
}

// ═══ Frontmatter parsing ══════════════════════════════════════════════════

type FrontmatterResult =
  | { readonly ok: true; readonly name: string; readonly description: string }
  | { readonly ok: false; readonly error: string };

/**
 * Extract `name:` and `description:` from a SKILL.md's YAML frontmatter.
 * Returns a discriminated union so callers can match.
 */
export function parseFrontmatter(content: string): FrontmatterResult {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match || !match[1]) {
    return { ok: false, error: "no YAML frontmatter (missing --- block)" };
  }
  let fm: Record<string, unknown>;
  try {
    fm = parseYaml(match[1]) as Record<string, unknown>;
  } catch (err) {
    return { ok: false, error: `YAML parse error: ${errMessage(err)}` };
  }
  if (!fm || typeof fm !== "object") {
    return { ok: false, error: "frontmatter did not parse to an object" };
  }
  const name = fm["name"];
  if (typeof name !== "string" || name.trim().length === 0) {
    return { ok: false, error: "missing required field `name`" };
  }
  const description = fm["description"];
  if (typeof description !== "string" || description.trim().length === 0) {
    return { ok: false, error: "missing required field `description`" };
  }
  return { ok: true, name: name.trim(), description: description.trim() };
}

/**
 * Strict skill-name policy: lowercase, dash-separated, alnum+dash only.
 * Mirrors `sanitizeRuleId`. Returns the sanitized name or null if it
 * reduces to empty (caller treats null as an error).
 */
export function sanitizeSkillName(name: string): string | null {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const trimmed = cleaned.replace(/^-+|-+$/g, "");
  if (trimmed.length === 0) return null;
  if (trimmed.length > 100) return trimmed.slice(0, 100).replace(/-+$/g, "");
  return trimmed;
}

// ═══ Helpers ══════════════════════════════════════════════════════════════

interface WiredDeps {
  readonly fs: typeof import("node:fs/promises");
  readonly fsSync: typeof import("node:fs");
  readonly childProcess: NonNullable<SkillInstallerDeps["childProcess"]>;
  readonly fetch: typeof fetch;
  readonly resolveUserSkillsDir: () => string;
  readonly resolveWorkspaceSkillsDir: () => string;
}

async function wireDeps(deps: SkillInstallerDeps | undefined): Promise<WiredDeps> {
  const fs = deps?.fs ?? (await import("node:fs/promises"));
  const fsSync = deps?.fsSync ?? (await import("node:fs"));
  const childProcess =
    deps?.childProcess ??
    (await (async () => {
      const cp = await import("node:child_process");
      return {
        spawn: (cmd: string, args: readonly string[], spawnOpts?: { readonly cwd?: string }) =>
          cp.spawn(cmd, [...args], { cwd: spawnOpts?.cwd, stdio: "pipe" }) as SpawnedProcess,
      };
    })());
  const fetcher = deps?.fetch ?? fetch;
  const resolveUserSkillsDir =
    deps?.resolveUserSkillsDir ?? (() => resolveWotannHomeSubdir("skills"));
  const resolveWorkspaceSkillsDir =
    deps?.resolveWorkspaceSkillsDir ?? (() => join(process.cwd(), ".wotann", "skills"));
  return {
    fs,
    fsSync,
    childProcess,
    fetch: fetcher,
    resolveUserSkillsDir,
    resolveWorkspaceSkillsDir,
  };
}

function normalizeOptions(
  options: SkillInstallOptions | undefined,
): Required<Pick<SkillInstallOptions, "target" | "force">> & {
  readonly verifyChecksum: string | undefined;
  readonly updateLockfile: boolean;
} {
  return {
    target: options?.target ?? "user",
    force: options?.force ?? false,
    verifyChecksum: options?.verifyChecksum,
    updateLockfile: options?.updateLockfile ?? true,
  };
}

async function makeStagingDir(fs: WiredDeps["fs"]): Promise<string> {
  const dir = join(
    tmpdir(),
    `wotann-skill-install-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function pathExists(fs: WiredDeps["fs"], path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch {
    return false;
  }
}

function failure(errors: readonly string[]): SkillInstallResult {
  return { success: false, errors };
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isGzip(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/**
 * Run a child process and wait for exit. Drains stdout/stderr into
 * memory for diagnostics on non-zero exit. Throws on non-zero exit
 * or process error.
 */
function runProcess(deps: WiredDeps, cmd: string, args: readonly string[]): Promise<void> {
  return new Promise((resolveProm, rejectProm) => {
    const child = deps.childProcess.spawn(cmd, args);
    const stderrChunks: string[] = [];
    child.stderr?.on("data", (chunk) => {
      stderrChunks.push(chunk.toString());
    });
    child.stdout?.on("data", () => {
      // Drain — we don't currently surface stdout. Keeps the pipe
      // from filling and blocking the child.
    });
    let settled = false;
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      rejectProm(err instanceof Error ? err : new Error(String(err)));
    });
    child.on("exit", (codeOrErr) => {
      if (settled) return;
      settled = true;
      const code = typeof codeOrErr === "number" ? codeOrErr : -1;
      if (code === 0) resolveProm();
      else {
        const tail = stderrChunks.join("").trim().slice(-512);
        rejectProm(new Error(`${cmd} ${args.join(" ")} exited ${code}${tail ? ": " + tail : ""}`));
      }
    });
  });
}

// ═══ Minimal ustar extractor ══════════════════════════════════════════════
//
// We deliberately avoid the `tar` npm package — it pulls in 8 transitive
// deps for what amounts to "iterate 512-byte blocks and write files".
// Supports type flags '0' (regular file) and '5' (directory). Long
// filenames (PAX/GNU long-link) are not supported; if a real-world
// archive needs them we'll add a fallback to `tar` here.

interface TarEntry {
  readonly name: string;
  readonly size: number;
  readonly typeflag: string;
  readonly data: Buffer;
}

function parseTar(buf: Buffer): readonly TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    // Empty block (all NULs) signals end of archive.
    if (header.every((b) => b === 0)) break;
    const name = readTarString(header, 0, 100);
    const sizeOctal = readTarString(header, 124, 12);
    const size = parseInt(sizeOctal.trim() || "0", 8);
    const typeflag = String.fromCharCode(header[156] ?? 0x30);
    offset += 512;
    const data = buf.subarray(offset, offset + size);
    entries.push({ name, size, typeflag, data });
    // Round up to next 512 boundary.
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

function readTarString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString("utf-8");
}

async function extractTar(buf: Buffer, dest: string, deps: WiredDeps): Promise<void> {
  const entries = parseTar(buf);
  for (const e of entries) {
    if (!e.name || e.name.includes("..")) continue; // path-traversal defense
    const outPath = join(dest, e.name);
    if (e.typeflag === "5") {
      await deps.fs.mkdir(outPath, { recursive: true });
      continue;
    }
    if (e.typeflag === "0" || e.typeflag === "" || e.typeflag === "\x00") {
      const parent = outPath.substring(0, outPath.lastIndexOf("/"));
      if (parent) await deps.fs.mkdir(parent, { recursive: true });
      await deps.fs.writeFile(outPath, e.data);
    }
  }
}

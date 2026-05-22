/**
 * Type contracts for the skill installer (`installSkill`).
 *
 * Separated from the implementation so the CLI verb, future RPC handler,
 * and any UI surface (desktop / iOS / TUI) can `import type` without
 * pulling node:fs / node:child_process into their bundle.
 *
 * ── Design notes ─────────────────────────────────────────────────────
 *  - All shapes are `readonly` — QB#1 immutability. Callers never
 *    mutate the source/options/result objects.
 *  - `SkillInstallSource.kind` is a closed discriminated union so the
 *    installer can switch exhaustively. New source kinds (e.g.
 *    "marketplace") would be added here first and the installer's
 *    `never`-check would force coverage.
 *  - `SkillInstallResult.errors` is always present (never undefined)
 *    so success vs. failure callers always have a uniform shape.
 *  - `installedPath` is absolute when success === true; undefined
 *    otherwise. We do NOT use an `{ok, ...} | {ok, error}` envelope
 *    because callers (CLI, future RPC) often need `installedPath` even
 *    in partial-success scenarios (e.g. SKILL.md missing AFTER clone —
 *    we surface the clone dir so the user can inspect it).
 */

/**
 * Where a skill is being installed FROM.
 *
 *  - "git":      `git clone <url>` — supports `subdir` (use the SKILL.md
 *                inside `<clone>/<subdir>/`) and `version` (checkout tag).
 *  - "local":    Copy a directory or `SKILL.md` file from the local
 *                filesystem.
 *  - "https":    Download an archive (tar.gz today) over HTTPS and
 *                extract it.
 *  - "registry": Reserved for a hosted skill marketplace. v0 returns an
 *                honest "not yet supported" error per QB#6 — no silent
 *                fake-success fallback.
 */
export interface SkillInstallSource {
  readonly kind: "git" | "local" | "https" | "registry";
  /** Git URL, local path, https URL, or registry id depending on kind. */
  readonly url: string;
  /** Optional sub-directory inside a cloned/extracted tree to use as the skill root. */
  readonly subdir?: string;
  /** Optional git tag / version pin (git kind only). */
  readonly version?: string;
}

/**
 * Where to land + how aggressively.
 *
 *  - `target`:         "user" (~/.wotann/skills/) vs. "workspace"
 *                      (<cwd>/.wotann/skills/). Defaults to "user".
 *  - `force`:          overwrite an existing skill directory of the same
 *                      name. Defaults to false (refuse to clobber).
 *  - `verifyChecksum`: hex sha256 of the SKILL.md content the caller
 *                      expects. Mismatch -> install rejected, nothing
 *                      written. Same shape as `rules install`.
 *  - `updateLockfile`: write/update wotann-skills.lock.json beside
 *                      the skills directory. Defaults to true.
 */
export interface SkillInstallOptions {
  readonly target?: "user" | "workspace";
  readonly force?: boolean;
  readonly verifyChecksum?: string;
  readonly updateLockfile?: boolean;
}

/**
 * Outcome envelope.
 *
 *  - `success`:        true iff a SKILL.md landed under the target dir.
 *  - `installedPath`:  absolute path to the skill's bundle dir (the
 *                      directory containing SKILL.md). Undefined on
 *                      failure.
 *  - `skillName`:      the `name:` from the SKILL.md frontmatter, used
 *                      by the CLI to print "✓ installed X" without
 *                      re-parsing the file.
 *  - `errors`:         never undefined; always an array. Empty on
 *                      success. Each entry is human-readable.
 *  - `lockfilePath`:   absolute path to the updated skill lockfile when
 *                      lockfile writing is enabled and succeeded.
 */
export interface SkillInstallResult {
  readonly success: boolean;
  readonly installedPath?: string;
  readonly skillName?: string;
  readonly lockfilePath?: string;
  readonly errors: readonly string[];
}

/**
 * Injectable I/O dependencies. Production callers pass undefined and
 * we resolve real node modules; tests pass mocks. QB#7 per-call state
 * — there is no module-level singleton.
 *
 * `childProcess.spawn` is typed minimally so tests don't need to
 * fabricate a full ChildProcess; the installer only consumes `on`,
 * `stdout`/`stderr` (drained for diagnostics), and the exit code via
 * `on("exit", cb)`.
 */
export interface SkillInstallerDeps {
  readonly fs?: typeof import("node:fs/promises");
  readonly fsSync?: typeof import("node:fs");
  readonly childProcess?: {
    readonly spawn: (
      cmd: string,
      args: readonly string[],
      opts?: { readonly cwd?: string },
    ) => SpawnedProcess;
  };
  readonly fetch?: typeof fetch;
  /**
   * Pluggable home-dir resolver. Defaults to `resolveWotannHomeSubdir("skills")`
   * but tests inject a temp dir so we never touch the real ~/.wotann/skills.
   */
  readonly resolveUserSkillsDir?: () => string;
  /**
   * Pluggable workspace-dir resolver. Defaults to
   * `<process.cwd()>/.wotann/skills`. Tests inject a temp dir.
   */
  readonly resolveWorkspaceSkillsDir?: () => string;
}

/**
 * Minimal contract for an injected child-process. Real `child_process.spawn`
 * returns a `ChildProcess` which satisfies this shape; tests can implement
 * a fake with no Node dependency.
 */
export interface SpawnedProcess {
  readonly stdout?: { readonly on: (event: "data", cb: (chunk: Buffer | string) => void) => void };
  readonly stderr?: { readonly on: (event: "data", cb: (chunk: Buffer | string) => void) => void };
  readonly on: (event: "exit" | "error", cb: (codeOrErr: number | null | Error) => void) => void;
}

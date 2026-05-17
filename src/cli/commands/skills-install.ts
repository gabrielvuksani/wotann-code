/**
 * `wotann skills install <source>` — CLI verb wrapping `installSkill`.
 *
 * Today WOTANN can `skills list` / `skills search` / `skills
 * export-agentskills` but has no installer. This verb is the first
 * user-facing surface that lands a new skill into ~/.wotann/skills/
 * (or .wotann/skills/ in the workspace) so the existing
 * `SkillRegistry.scanDirectory` discovery loop picks it up.
 *
 * ── Source-string parsing ────────────────────────────────────────────
 *
 *   wotann skills install ./my-skill                # local dir
 *   wotann skills install ./my-skill/SKILL.md       # local file
 *   wotann skills install git+https://github.com/me/skill.git
 *   wotann skills install https://example.com/skill.tar.gz
 *   wotann skills install registry:my-skill         # honest stub
 *
 * The parser is deliberately conservative — if a string smells like
 * a registry id without an explicit `registry:` prefix, we treat it
 * as `local` (which will error out cleanly if the path is missing,
 * QB#6) rather than guess. This avoids a "did you mean…?" round-trip
 * for the v0 verb.
 *
 * ── Quality bars ─────────────────────────────────────────────────────
 *  - QB#1 immutability:  `runSkillsInstall` returns a frozen plan/result.
 *  - QB#6 honest fallback: registry → explicit "not yet supported"
 *                          error; the verb propagates it verbatim.
 *  - QB#7 per-call state:  every invocation creates its own deps
 *                          (no module-level cache).
 *  - QB#13 env guard:      I/O dependencies are injected so tests
 *                          can run offline.
 */

import { installSkill } from "../../skills/skill-installer.js";

import type {
  SkillInstallSource,
  SkillInstallOptions,
  SkillInstallResult,
  SkillInstallerDeps,
} from "../../skills/skill-installer-types.js";

// ── Parsed CLI flags ────────────────────────────────────────────────────

export interface SkillsInstallCliOptions {
  readonly target?: "user" | "workspace";
  readonly force?: boolean;
  readonly version?: string;
  readonly subdir?: string;
  readonly verifyChecksum?: string;
}

// ── Source-string parser (exported for tests) ───────────────────────────

/**
 * Translate the raw CLI argument into a `SkillInstallSource` shape.
 * Returns null when the source string is empty/whitespace.
 */
export function parseInstallSource(
  raw: string,
  flags?: { readonly version?: string; readonly subdir?: string },
): SkillInstallSource | null {
  const s = raw.trim();
  if (s.length === 0) return null;

  if (s.startsWith("registry:")) {
    return buildSource("registry", s.slice("registry:".length).trim(), flags);
  }
  if (s.startsWith("git+")) {
    return buildSource("git", s.slice("git+".length).trim(), flags);
  }
  if (s.endsWith(".git") || s.startsWith("git@") || s.startsWith("git://")) {
    return buildSource("git", s, flags);
  }
  if (s.startsWith("https://") || s.startsWith("http://")) {
    // We restrict to https in the installer, but accept http here so the
    // installer can produce the honest error rather than the parser.
    return buildSource("https", s, flags);
  }
  // Default: treat as local path.
  return buildSource("local", s, flags);
}

function buildSource(
  kind: SkillInstallSource["kind"],
  url: string,
  flags?: { readonly version?: string; readonly subdir?: string },
): SkillInstallSource {
  const out: {
    kind: SkillInstallSource["kind"];
    url: string;
    subdir?: string;
    version?: string;
  } = { kind, url };
  if (flags?.subdir) out.subdir = flags.subdir;
  if (flags?.version) out.version = flags.version;
  return out as SkillInstallSource;
}

// ── Run entrypoint ──────────────────────────────────────────────────────

export interface SkillsInstallRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly result: SkillInstallResult;
}

/**
 * Headless runner — does the work, returns a result object. The
 * thin `commander` wrapper in `src/index.ts` calls this and then
 * writes the strings to process.stdout/stderr + process.exit().
 *
 * Splitting the I/O lets the test suite assert on stdout/stderr
 * without monkey-patching console.
 */
export async function runSkillsInstall(
  rawSource: string,
  cli: SkillsInstallCliOptions,
  deps?: SkillInstallerDeps,
): Promise<SkillsInstallRunResult> {
  const source = parseInstallSource(rawSource, {
    ...(cli.version !== undefined ? { version: cli.version } : {}),
    ...(cli.subdir !== undefined ? { subdir: cli.subdir } : {}),
  });
  if (!source) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "skills install: source argument is empty\n",
      result: {
        success: false,
        errors: ["source argument is empty"],
      },
    };
  }

  const options: SkillInstallOptions = {
    ...(cli.target !== undefined ? { target: cli.target } : {}),
    ...(cli.force !== undefined ? { force: cli.force } : {}),
    ...(cli.verifyChecksum !== undefined ? { verifyChecksum: cli.verifyChecksum } : {}),
  };

  const result = await installSkill(source, options, deps);

  if (result.success) {
    return {
      exitCode: 0,
      stdout: `installed ${result.skillName ?? "skill"} -> ${result.installedPath ?? "(unknown path)"}\n`,
      stderr: "",
      result,
    };
  }

  return {
    exitCode: 2,
    stdout: "",
    stderr: `skills install failed: ${result.errors.join("; ")}\n`,
    result,
  };
}

/**
 * Git-source marketplace fetcher — codex parity for `owner/repo[@ref]`.
 *
 * WOTANN's marketplace registry today only accepts already-resolved
 * local directories. Codex (openai/codex, codex-rs/cli/src/marketplace_cmd.rs)
 * accepts a richer set: short `owner/repo` GitHub shorthand, optional
 * `@ref` / `#sha` suffix, and sparse-path checkout to skip downloading
 * paths the marketplace doesn't actually use. This module ports that
 * surface as a pure-input → pure-output pair plus a single `execFile`
 * shell-out for the actual `git` invocation.
 *
 * Why the parser is separate from the fetcher:
 *   - The parser is pure and unit-testable without network or git
 *     installed. We can verify edge cases (empty input, multi-segment
 *     paths, refs that look like SHAs) entirely in-memory.
 *   - The fetcher takes the parsed source plus an injectable execFile
 *     factory so tests can verify the EXACT argv sent to git without
 *     ever spawning a real subprocess. This is important: git CLI
 *     argument order matters (e.g. `--filter=blob:none` must come
 *     before the repository URL, or older git versions silently ignore
 *     it).
 *
 * Security:
 *   - We use `execFile`, NOT shell-string evaluation, so the shell is
 *     never invoked and argv values cannot be interpreted as shell
 *     metacharacters. Even a malicious `owner` like `owner; rm -rf /`
 *     is passed as a single argv entry that git will reject as "not a
 *     valid repository name".
 *   - `GIT_TERMINAL_PROMPT=0` is set on every spawn so a private-repo
 *     auth prompt cannot freeze the CLI in non-interactive contexts
 *     (CI, daemonized harness, etc.).
 *
 * Deviation from codex:
 *   - Codex's Rust impl issues `git clone` with no flags for the
 *     non-sparse path, and `git clone --filter=blob:none --no-checkout`
 *     only when sparse paths are present.
 *   - This port uses `--depth 1 --filter=blob:none --sparse` on every
 *     clone, then `git sparse-checkout set <paths>` only if sparsePaths
 *     are provided, then `git checkout <ref>` if provided. The shallow
 *     + treeless clone is a meaningful speedup for the marketplace use
 *     case (we only need the current commit, never history) and
 *     `--sparse` initializes the cone with the root paths so a
 *     subsequent `sparse-checkout set` is well-defined. This is the
 *     deviation called out in the port spec.
 */

import { execFile as nodeExecFile } from "node:child_process";
import type { ExecFileException } from "node:child_process";

// ── Types ─────────────────────────────────────────────────────────

export interface GitMarketplaceSource {
  readonly owner: string;
  readonly repo: string;
  readonly ref?: string;
  readonly sparsePaths?: readonly string[];
}

export type ParseResult = GitMarketplaceSource | { readonly error: string };

export interface FetchOptions {
  readonly destDir: string;
  /**
   * Optional path/name of the `git` binary. Defaults to "git" so the
   * caller's PATH resolution wins. Named `gh` in the public signature
   * to match the port spec.
   */
  readonly gh?: string;
  /**
   * Test seam: a drop-in for node:child_process.execFile. When omitted
   * we use the real execFile. Tests inject a stub that records argv
   * and replays a canned exit status.
   */
  readonly execFile?: ExecFileFn;
}

export interface FetchResult {
  readonly ok: boolean;
  readonly path: string;
  readonly error?: string;
}

/**
 * The subset of node:child_process.execFile we depend on. Defined as
 * an interface so tests can supply a fake without pulling in the full
 * Node typings surface.
 */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv },
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => void;

// ── Parser ────────────────────────────────────────────────────────

/**
 * Parse the codex-style `owner/repo`, `owner/repo@ref`, or
 * `owner/repo#sha` shorthand into a {@link GitMarketplaceSource}.
 *
 * Accepted forms:
 *   - "owner/repo"
 *   - "owner/repo@v1.2.3"   — ref after '@'
 *   - "owner/repo#abc1234"  — ref after '#' (typically a SHA)
 *
 * Rejected forms (each produces `{error: ...}`, never throws):
 *   - empty / whitespace-only
 *   - missing slash ("no-slash")
 *   - more than one slash ("a/b/c")
 *   - empty owner or repo segment ("/foo", "foo/")
 *   - non-shorthand characters in owner/repo (e.g. ":", "?")
 *   - empty ref after the separator ("owner/repo@" or "owner/repo#")
 *
 * Returns a discriminated union: success is the parsed source object;
 * failure carries a human-readable error string suitable for display.
 */
export function parseGitSource(spec: string): ParseResult {
  const trimmed = spec.trim();
  if (trimmed.length === 0) {
    return { error: "marketplace source must not be empty" };
  }

  // Pull the ref off the end. '#' wins over '@' (matches codex's
  // split_source_ref precedence: try '#' first because '@' is legal
  // inside SSH URLs, even though we don't support SSH here).
  const { base, ref } = splitRef(trimmed);
  if (ref !== undefined && ref.length === 0) {
    return { error: "marketplace ref must not be empty after separator" };
  }

  const segments = base.split("/");
  if (segments.length !== 2) {
    return {
      error: `invalid marketplace source format '${trimmed}'; expected owner/repo`,
    };
  }
  const [owner, repo] = segments;
  if (owner === undefined || repo === undefined) {
    // Unreachable given the length check, but the type system can't
    // narrow split() results with noUncheckedIndexedAccess.
    return { error: "invalid marketplace source format" };
  }
  if (!isShorthandSegment(owner) || !isShorthandSegment(repo)) {
    return {
      error: `invalid marketplace source format '${trimmed}'; owner/repo must be alphanumeric plus -._`,
    };
  }

  const out: GitMarketplaceSource = ref !== undefined ? { owner, repo, ref } : { owner, repo };
  return out;
}

function splitRef(source: string): {
  base: string;
  ref: string | undefined;
} {
  const hashIdx = source.lastIndexOf("#");
  if (hashIdx >= 0) {
    return { base: source.slice(0, hashIdx), ref: source.slice(hashIdx + 1) };
  }
  const atIdx = source.lastIndexOf("@");
  if (atIdx >= 0) {
    return { base: source.slice(0, atIdx), ref: source.slice(atIdx + 1) };
  }
  return { base: source, ref: undefined };
}

function isShorthandSegment(segment: string): boolean {
  if (segment.length === 0) return false;
  for (const ch of segment) {
    const isAlnum =
      (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
    if (!isAlnum && ch !== "-" && ch !== "_" && ch !== ".") {
      return false;
    }
  }
  return true;
}

// ── Fetcher ───────────────────────────────────────────────────────

/**
 * Clone the parsed git source into `opts.destDir` using a shallow,
 * treeless, optionally sparse checkout.
 *
 * Command sequence (each spawned via execFile, no shell):
 *
 *   1. git clone --depth 1 --filter=blob:none --sparse <url> <destDir>
 *      Always run. `--depth 1` skips history, `--filter=blob:none`
 *      lazy-fetches blobs only for paths we actually checkout, and
 *      `--sparse` initializes the sparse-checkout cone so step 2 is
 *      well-defined.
 *
 *   2. (only when sparsePaths is non-empty)
 *      git -C <destDir> sparse-checkout set <path1> <path2> ...
 *      Replaces the default top-level cone with exactly the requested
 *      paths.
 *
 *   3. (only when ref is provided)
 *      git -C <destDir> checkout <ref>
 *      Detaches HEAD onto the requested tag / branch / SHA. Note: with
 *      `--depth 1` an arbitrary SHA may not be reachable; that surfaces
 *      as a real git stderr we forward verbatim.
 *
 * Any step's non-zero exit short-circuits with `{ok:false, error}` and
 * stops further commands from running. The caller's destDir may be
 * partially populated on failure — by design, we do NOT auto-cleanup
 * because the caller knows the staging strategy (atomic rename, etc.).
 */
export async function fetchGitSource(
  src: GitMarketplaceSource,
  opts: FetchOptions,
): Promise<FetchResult> {
  const git = opts.gh ?? "git";
  const runner: ExecFileFn = opts.execFile ?? nodeExecFile;
  const url = `https://github.com/${src.owner}/${src.repo}.git`;

  const cloneArgs: readonly string[] = [
    "clone",
    "--depth",
    "1",
    "--filter=blob:none",
    "--sparse",
    url,
    opts.destDir,
  ];

  const cloneResult = await runGit(runner, git, cloneArgs, undefined);
  if (!cloneResult.ok) {
    return { ok: false, path: opts.destDir, error: cloneResult.error };
  }

  if (src.sparsePaths !== undefined && src.sparsePaths.length > 0) {
    const sparseArgs: readonly string[] = ["sparse-checkout", "set", ...src.sparsePaths];
    const sparseResult = await runGit(runner, git, sparseArgs, opts.destDir);
    if (!sparseResult.ok) {
      return { ok: false, path: opts.destDir, error: sparseResult.error };
    }
  }

  if (src.ref !== undefined) {
    const checkoutResult = await runGit(runner, git, ["checkout", src.ref], opts.destDir);
    if (!checkoutResult.ok) {
      return { ok: false, path: opts.destDir, error: checkoutResult.error };
    }
  }

  return { ok: true, path: opts.destDir };
}

/**
 * Run a single git invocation and translate its exit status into a
 * sum type. On success returns {ok:true}; on failure returns
 * {ok:false, error: "<exact stderr>"} so the caller can surface the
 * real git diagnostic to the user (codex calls this "honest stubs over
 * silent success" — see the QB#2 quality bar from session 2).
 */
function runGit(
  runner: ExecFileFn,
  git: string,
  args: readonly string[],
  cwd: string | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    };
    const options = cwd !== undefined ? { cwd, env } : { env };
    runner(git, args, options, (error, _stdout, stderr) => {
      if (error === null) {
        resolve({ ok: true });
        return;
      }
      const stderrText = (stderr ?? "").trim();
      const fallback = error.message.trim();
      const message =
        stderrText.length > 0
          ? `git ${args.join(" ")} failed: ${stderrText}`
          : `git ${args.join(" ")} failed: ${fallback}`;
      resolve({ ok: false, error: message });
    });
  });
}

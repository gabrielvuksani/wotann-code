/**
 * platform — single source of truth for OS-aware system calls.
 *
 * WOTANN runs on macOS, Linux, AND Windows. POSIX assumptions
 * scattered across the codebase (hardcoded `bash`, `/bin/sh`,
 * `which`, literal `/tmp`, `process.env.HOME`, `:` PATH separator)
 * silently break on Windows. This module centralizes the
 * platform branches so callers route everything through one
 * helper instead of duplicating `process.platform === "win32"`
 * checks at every call site.
 *
 * Quality bars:
 *   - Pure functions (no module-level state, no env mutation)
 *   - Frozen return objects for shape stability
 *   - Tests live in tests/utils/platform.test.ts and exercise
 *     win32/darwin/linux branches via explicit overrides
 */

import { homedir, tmpdir } from "node:os";
import { join as pathJoin, delimiter as pathDelimiter } from "node:path";
import { existsSync } from "node:fs";

export type SupportedPlatform = NodeJS.Platform;

export interface PlatformShell {
  /** The shell binary to invoke (e.g. "cmd.exe" or "/bin/sh"). */
  readonly cmd: string;
  /**
   * Argument prefix for `execFile`/`spawn`. Combine with the actual
   * command via a single trailing string argument so shell injection
   * surface stays minimal. e.g. `[...args, "echo hello"]`.
   */
  readonly args: readonly string[];
}

/**
 * Resolve the appropriate shell for the current platform.
 *
 * On Windows, returns cmd.exe with /c so callers can pass a single
 * command string. POSIX systems use /bin/sh -c by default; bash is
 * preferred when explicitly available but /bin/sh is the POSIX
 * lowest-common-denominator (avoids "bash not on PATH" failures on
 * minimal containers).
 *
 * Callers that need bash specifically (e.g. for arrays, [[ ]],
 * process substitution) should branch on `process.platform` AND
 * verify `bash` is on PATH via `whichBinary("bash")` first.
 */
export function getPlatformShell(platformOverride?: SupportedPlatform): PlatformShell {
  const p = platformOverride ?? process.platform;
  if (p === "win32") {
    return Object.freeze({
      cmd: "cmd.exe",
      args: Object.freeze(["/c"]),
    });
  }
  return Object.freeze({
    cmd: "/bin/sh",
    args: Object.freeze(["-c"]),
  });
}

/**
 * Build the argv for executing a single shell command portably.
 * Returns the full argv ready to pass to `execFile` / `spawn`.
 */
export function buildShellCommand(
  command: string,
  platformOverride?: SupportedPlatform,
): { readonly file: string; readonly argv: readonly string[] } {
  const shell = getPlatformShell(platformOverride);
  return Object.freeze({
    file: shell.cmd,
    argv: Object.freeze([...shell.args, command]),
  });
}

/**
 * Return the OS-appropriate "which" binary name. Windows ships
 * `where.exe`; POSIX has `which` on PATH by default.
 *
 * Callers should invoke this and check exit code rather than parsing
 * stdout — the `where`/`which` output formats differ (where emits
 * absolute paths separated by CRLF; which emits one path per line).
 */
export function whichBinary(platformOverride?: SupportedPlatform): "where" | "which" {
  const p = platformOverride ?? process.platform;
  return p === "win32" ? "where" : "which";
}

/**
 * PATH list separator. POSIX uses `:`, Windows uses `;`. Centralized
 * here so callers never inline the literal — that's a class of bug
 * the prior audit caught at src/sandbox/extended-backends.ts:176.
 */
export function getPathDelimiter(platformOverride?: SupportedPlatform): ":" | ";" {
  const p = platformOverride ?? process.platform;
  return p === "win32" ? ";" : ":";
}

/**
 * Re-export from `node:path` for callers that want the canonical
 * separator without re-importing node:path. Identical to
 * `getPathDelimiter()` on every modern Node.
 */
export const PATH_DELIMITER: string = pathDelimiter;

/**
 * Resolve the user's home directory, OS-aware. `process.env.HOME`
 * is empty on Windows by default — Node's `os.homedir()` reads from
 * USERPROFILE on Windows and HOME elsewhere.
 */
export function getHomeDir(): string {
  return homedir();
}

/**
 * Resolve the OS-appropriate temp directory. Hardcoded `/tmp`
 * literals fail on Windows; `process.env.TMPDIR` is POSIX-only.
 * Node's `os.tmpdir()` is the canonical source.
 */
export function getTempDir(): string {
  return tmpdir();
}

/**
 * Best-effort chmod wrapper. POSIX file modes are meaningless on
 * Windows FAT/exFAT; the SDK throws EINVAL/ENOSYS on those layers.
 * Wraps the sync chmod in a try/catch so callers don't have to.
 *
 * Returns true when chmod succeeded, false when it threw — callers
 * that need to confirm POSIX-mode semantics should branch on the
 * return value. For pure "let me try to make this executable"
 * use-cases, the return value can be ignored.
 */
export function chmodBestEffort(
  fs: { chmodSync: (path: string, mode: number) => void },
  filePath: string,
  mode: number,
): boolean {
  try {
    fs.chmodSync(filePath, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the platform-specific name of a Node tooling binary. On
 * Windows, npm/npx/yarn/pnpm install as `.cmd` shims (e.g. npx.cmd)
 * which spawnSync/execFile MUST receive literally — bare "npx" ENOENTs.
 * On POSIX the bare name resolves via PATH.
 */
export function nodeToolBinary(
  name: "npx" | "npm" | "yarn" | "pnpm" | "tsc",
  platformOverride?: SupportedPlatform,
): string {
  const p = platformOverride ?? process.platform;
  return p === "win32" ? `${name}.cmd` : name;
}

/**
 * Compute the candidate executable extensions for the current platform.
 *
 * On Windows, the Win32 process loader needs the FULL filename (npm
 * installs shims as `<name>.cmd`, native binaries as `<name>.exe`).
 * `%PATHEXT%` (semicolon-separated) tells the loader which extensions
 * are executable, in priority order. We fall back to the canonical
 * Microsoft default `.EXE;.CMD;.BAT;.COM` when the env var is missing.
 *
 * On POSIX, executables have no required extension — the only candidate
 * is the empty string (i.e. the bare name).
 *
 * The leading empty string on Windows handles the case where the caller
 * already supplied an extension (e.g. `name="docker.exe"`). It must
 * come FIRST so a literal-extension match wins over the
 * `name + extra-extension` candidates that would otherwise duplicate
 * the dot.
 */
export function pathExtCandidates(platformOverride?: SupportedPlatform): readonly string[] {
  const p = platformOverride ?? process.platform;
  if (p !== "win32") return [""];
  const raw = process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM";
  return [
    "",
    ...raw
      .toLowerCase()
      .split(";")
      .map((e) => e.trim())
      .filter((e) => e.length > 0),
  ];
}

/**
 * Search %PATH% for a binary, appending platform-specific executable
 * extensions on Windows. Returns the first absolute path that exists,
 * or null if no candidate matches.
 *
 * Why a shared helper: prior to LOW-4 fix, this exact lookup pattern was
 * duplicated in `src/sandbox/extended-backends.ts:179-199` AND
 * implicitly assumed in `claudeBinary()` (which hardcoded `.cmd` and
 * skipped both `.exe` and `.bat`). Both call sites now route through
 * this helper so the PATHEXT logic lives in one place.
 *
 * The platform override is for tests — production callers omit it and
 * we read `process.platform` directly. PATH is read from the env each
 * call (no caching) so tests that mutate `process.env.PATH` between
 * calls see the change.
 */
export function resolveBinaryWithExt(
  name: string,
  platformOverride?: SupportedPlatform,
  envOverride?: NodeJS.ProcessEnv,
): string | null {
  if (typeof name !== "string" || name.length === 0) return null;
  const env = envOverride ?? process.env;
  const paths = (env["PATH"] ?? "").split(getPathDelimiter(platformOverride));
  const exts = pathExtCandidates(platformOverride);
  for (const dir of paths) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        const candidate = pathJoin(dir, name + ext);
        if (existsSync(candidate)) return candidate;
      } catch {
        // skip — bad path entry (Windows can have malformed PATH segs)
      }
    }
  }
  return null;
}

/**
 * Boolean wrapper around {@link resolveBinaryWithExt}: returns true
 * when the named binary is reachable on PATH (with PATHEXT-aware
 * resolution on Windows). Equivalent to `resolveBinaryWithExt(name) !== null`.
 */
export function isBinaryOnPath(
  name: string,
  platformOverride?: SupportedPlatform,
  envOverride?: NodeJS.ProcessEnv,
): boolean {
  return resolveBinaryWithExt(name, platformOverride, envOverride) !== null;
}

/**
 * Resolve the Claude Code CLI binary name for the current platform.
 *
 * The `claude` package installs as a shim on Windows (typically
 * `claude.cmd`, sometimes `claude.exe` from a SEA build, or `claude.bat`
 * from a custom installer). `child_process.spawn` without `shell: true`
 * resolves bare commands LITERALLY against the Win32 process loader —
 * `claude` ≠ `claude.cmd` to that loader, so a bare spawn ENOENTs and
 * the Claude Code provider becomes unusable.
 *
 * Strategy: on Windows, ASK the OS via {@link resolveBinaryWithExt}
 * which extension is actually present; fall back to `claude.cmd` if no
 * candidate is on PATH (so the eventual ENOENT is informative). On
 * POSIX, the bare name suffices and PATH lookup handles the rest.
 *
 * Centralized here so every call site routes through the same helper —
 * future Claude CLI rename or shim format change touches one location.
 */
export function claudeBinary(platformOverride?: SupportedPlatform): string {
  const p = platformOverride ?? process.platform;
  if (p !== "win32") return "claude";
  // Try the OS lookup first so a `.exe` or `.bat` install wins over the
  // hardcoded `.cmd` default.
  const resolved = resolveBinaryWithExt("claude", "win32");
  if (resolved !== null) {
    // Strip the directory and return only the filename — callers pass
    // this to spawn/execFile which prefer the bare shim name (so PATH
    // resolution still applies and we don't leak absolute paths into
    // logs). The extension is what matters here.
    const lastSep = Math.max(resolved.lastIndexOf("/"), resolved.lastIndexOf("\\"));
    return lastSep === -1 ? resolved : resolved.slice(lastSep + 1);
  }
  return "claude.cmd";
}

/**
 * Convenience predicate for branches that need to know "are we on
 * Windows right now". Equivalent to `process.platform === "win32"`
 * but accepts an override for tests.
 */
export function isWindows(platformOverride?: SupportedPlatform): boolean {
  const p = platformOverride ?? process.platform;
  return p === "win32";
}

/**
 * Return the platform's null sink path for shell redirects.
 * cmd.exe uses `NUL`; /bin/sh uses `/dev/null`.
 *
 * Use when embedding a redirect into a shell command string passed to
 * `buildShellCommand`. Example:
 *   const redirect = `2>${nullDevice()}`;
 *   buildShellCommand(`tool ${redirect} || fallback`);
 */
export function nullDevice(platformOverride?: SupportedPlatform): string {
  const p = platformOverride ?? process.platform;
  return p === "win32" ? "NUL" : "/dev/null";
}

/**
 * Return the URL-opener binary for the current platform.
 * Windows uses `cmd.exe /c start "" <url>`, macOS uses `open`,
 * everything else uses `xdg-open`.
 *
 * Returns `{file, argv}` ready for `execFile`/`spawn`, with the URL
 * placeholder slot indicated by appending `<url>` to argv at call site.
 *
 * Throws on URL inputs that contain cmd.exe metacharacters (`&|<>` etc)
 * because `start` is a shell-internal command and re-parses its args
 * even when invoked via execFile. Callers must pass an http(s) URL;
 * the validator rejects everything else.
 */
export class UnsafeUrlError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnsafeUrlError";
  }
}

function validateUrlForOpener(url: string): void {
  if (typeof url !== "string" || url.length === 0) {
    throw new UnsafeUrlError("urlOpener: url must be a non-empty string");
  }
  if (url.length > 4096) {
    throw new UnsafeUrlError("urlOpener: url exceeds 4096 chars");
  }
  // Scheme allowlist FIRST so unsupported schemes produce the clearest
  // failure mode. file:// is allowed for local docs (README paths).
  if (!/^(?:https?:\/\/|file:\/\/)/i.test(url)) {
    throw new UnsafeUrlError("urlOpener: only http(s) and file:// URLs are accepted");
  }
  // After scheme passes, reject any control char (CR/LF/NUL) plus
  // cmd.exe metacharacters. Even the macOS/Linux openers are safer
  // rejecting these — a CR in a URL is universally a sign of injection.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f&|<>^"`]/.test(url)) {
    throw new UnsafeUrlError(
      'urlOpener: url contains control or shell-meta chars (&|<>^"` or CR/LF)',
    );
  }
}

export function urlOpener(
  url: string,
  platformOverride?: SupportedPlatform,
): { readonly file: string; readonly argv: readonly string[] } {
  validateUrlForOpener(url);
  const p = platformOverride ?? process.platform;
  if (p === "win32") {
    // `start ""` — the empty quoted string is the window-title slot;
    // without it, `start` would treat the URL as the title.
    return Object.freeze({
      file: "cmd.exe",
      argv: Object.freeze(["/c", "start", "", url]),
    });
  }
  if (p === "darwin") {
    return Object.freeze({
      file: "open",
      argv: Object.freeze([url]),
    });
  }
  return Object.freeze({
    file: "xdg-open",
    argv: Object.freeze([url]),
  });
}

/**
 * Convenience predicate for macOS. Used by macOS-only paths like
 * the seatbelt sandbox executor.
 */
export function isMacOS(platformOverride?: SupportedPlatform): boolean {
  const p = platformOverride ?? process.platform;
  return p === "darwin";
}

/**
 * Return the clipboard-write binary + argv for the current platform.
 * macOS: `pbcopy` (no args; reads from stdin)
 * Windows: `clip` (no args; reads from stdin — built-in since XP)
 * Linux: `xclip -selection clipboard` (most distros) — caller falls back
 *   to `wl-copy` (Wayland) if xclip fails. This helper returns the
 *   PRIMARY tool; callers should handle ENOENT with a fallback chain
 *   per `clipboardCopyFallback()`.
 *
 * Usage:
 *   const { file, argv } = clipboardCopy();
 *   execFileSync(file, [...argv], { input: text, timeout: 2000 });
 *
 * Returns `{file, argv}` ready for `execFile`/`spawn` with stdin input.
 */
export function clipboardCopy(platformOverride?: SupportedPlatform): {
  readonly file: string;
  readonly argv: readonly string[];
} {
  const p = platformOverride ?? process.platform;
  if (p === "win32") {
    return Object.freeze({
      file: "clip",
      argv: Object.freeze([] as readonly string[]),
    });
  }
  if (p === "darwin") {
    return Object.freeze({
      file: "pbcopy",
      argv: Object.freeze([] as readonly string[]),
    });
  }
  // Linux + other POSIX: xclip is the most common; wl-copy is Wayland-only.
  return Object.freeze({
    file: "xclip",
    argv: Object.freeze(["-selection", "clipboard"] as readonly string[]),
  });
}

/**
 * Fallback chain for Linux/POSIX where the primary `clipboardCopy()` may
 * fail (xclip not installed on Wayland-only systems, etc). Returns
 * ordered candidates. Caller tries each until one succeeds.
 *
 * Windows + macOS have a single canonical tool so the fallback chain
 * collapses to one entry.
 */
export function clipboardCopyFallback(
  platformOverride?: SupportedPlatform,
): readonly { readonly file: string; readonly argv: readonly string[] }[] {
  const p = platformOverride ?? process.platform;
  if (p === "win32") {
    return Object.freeze([clipboardCopy("win32")]);
  }
  if (p === "darwin") {
    return Object.freeze([clipboardCopy("darwin")]);
  }
  return Object.freeze([
    Object.freeze({
      file: "xclip",
      argv: Object.freeze(["-selection", "clipboard"] as readonly string[]),
    }),
    Object.freeze({ file: "wl-copy", argv: Object.freeze([] as readonly string[]) }),
    Object.freeze({
      file: "xsel",
      argv: Object.freeze(["--clipboard", "--input"] as readonly string[]),
    }),
  ]);
}

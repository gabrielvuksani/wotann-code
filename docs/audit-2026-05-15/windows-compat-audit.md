# WOTANN Windows Compatibility Audit — 2026-05-15

**Scope:** static read-only review of WOTANN 0.5.44 on darwin host targeting Windows 10/11.
**Audit cap:** 60 minutes, parallel grep + spot-reads. No fixes applied.
**Engines field:** `"node": ">=22.13.0"` (package.json:23–25). Achievable on Win 10/11 via `winget install OpenJS.NodeJS.LTS`.

The reporter mentioned an "unsupported engine" error. There is **no obvious source of that error in the WOTANN package itself** — package.json is well-formed and Node 22 is supported on Windows. The most likely cause is one of:

1. The user installed on Node <22 (the warning comes from npm itself, not WOTANN). Doctor only validates `≥20` (see `LOW-1`).
2. A transitive dep declares a stricter engine. `npm install -g wotann` would surface those as warnings unless the user has `engine-strict=true` in `.npmrc`.
3. The user is on the `0.5.x` line and Node 22.13 specifically is not yet on their machine. install.ps1 enforces `≥22` so this would surface as a clean fail there.

Recommend adding a runtime preflight in `dist/index.js` (~5 LOC) that reads `process.versions.node`, compares to `>=22.13.0`, and prints a friendly error before any other module loads. See `MED-3`.

---

## Severity Legend

- **CRIT** — Windows users cannot run WOTANN at all, or daemon/IPC silently fails
- **HIGH** — Major feature breaks on Windows (commands fail, clipboard dead, daemon unreachable)
- **MED** — Minor feature degradation or confusing error messages
- **LOW** — Cosmetic / documentation / future-proofing

---

## CRIT findings

### CRIT-1 — `unified-exec.ts` passes POSIX `-c` flag to `cmd.exe` on Windows

**File:** `src/sandbox/unified-exec.ts:314`
**Symptom:** Every shell command routed through `UnifiedExecSession.runShell()` will fail on Windows. The constructor correctly resolves `this.shell = getPlatformShell().cmd` (returns `cmd.exe` on win32), but the spawn call hardcodes `["-c", cmdToRun]`. `cmd.exe` uses `/c`, not `-c`. The result is `cmd.exe -c <command>` which Windows treats as an invalid switch and returns a non-zero exit with no useful stderr.

```ts
const child = spawn(this.shell, ["-c", cmdToRun], { ... });
```

**Fix recommendation:** Use `buildShellCommand()` from `src/utils/platform.ts` which already returns the correct `{ file, argv }` tuple per platform. Replace with:
```ts
const { file, argv } = buildShellCommand(cmdToRun);
const child = spawn(file, [...argv], { ... });
```

---

### CRIT-2 — `isDaemonIpcReachable` early-exits on Windows via existsSync on named pipe

**File:** `src/index.ts:6470–6473`
**Symptom:** Named pipes on Windows live in the kernel namespace `\\.\pipe\...`, not the filesystem. `existsSync("\\\\.\\pipe\\wotann-kairos")` always returns false on Windows, so this function reports the daemon is unreachable even when it IS running and accepting connections. Cascades into every command that calls `ensureDaemonIpcForCommand()`.

```ts
async function isDaemonIpcReachable(timeoutMs: number = 750): Promise<boolean> {
  const { socketPath } = getDaemonPaths();
  if (!existsSync(socketPath)) return false;     // ← always false on win32
  ...
}
```

**Fix recommendation:** Import `isNamedPipe` from `src/daemon/transport/socket-path.ts` and gate the existsSync check (matches the pattern already used at `src/cli/commands.ts:223` and `src/cli/thin-client.ts:91`):

```ts
if (!isNamedPipe(socketPath) && !existsSync(socketPath)) return false;
```

---

### CRIT-3 — Daemon doctor diagnostic reports "socket missing" on Windows even when daemon runs

**File:** `src/index.ts:6577–6581`
**Symptom:** Same root cause as CRIT-2 — `existsSync(socketPath)` on a `\\.\pipe\...` path returns false. The diagnostic falsely reports "IPC socket is missing" to the user, masking the real reason a connection failed.

**Fix recommendation:** Wrap with `isNamedPipe` guard or replace with a try-connect probe (see thin-client.ts:91 pattern).

---

### CRIT-4 — `KairosIPCServer.stop()` calls unlinkSync on named pipe path

**File:** `src/daemon/kairos-ipc.ts:286–288`
**Symptom:** The `start()` method correctly skips the `existsSync + unlinkSync` cleanup for named pipes (line 236, guarded by `!pipeMode`), but the symmetric `stop()` method does NOT have the same guard. On Windows, `unlinkSync("\\\\.\\pipe\\wotann-kairos")` will throw an ENOENT error during normal daemon shutdown.

```ts
// Clean up socket file
if (existsSync(this.config.socketPath)) {       // ← false on win32 anyway
  unlinkSync(this.config.socketPath);
}
```

**Fix recommendation:** Mirror the `pipeMode` check from `start()`. Note: the `existsSync` returns false on Windows anyway so the unlink never runs in practice — but the missing guard is fragile and will bite if Node ever changes named-pipe FS semantics.

---

### CRIT-5 — `KairosIPCClient.connect()` and `isDaemonRunning()` use bare existsSync on socket path

**File:** `src/daemon/kairos-ipc.ts:434, 561`
**Symptom:** Both methods short-circuit-fail on Windows because `existsSync` returns false on named pipe paths. Affects every code path that imports KairosIPCClient and probes daemon liveness (which is most CLI commands).

```ts
// connect():
if (!existsSync(this.socketPath)) { resolve(false); return; }    // ← always false on win32

// isDaemonRunning():
static isDaemonRunning(socketPath?: string): boolean {
  return existsSync(socketPath ?? DEFAULT_SOCKET_PATH);            // ← always false on win32
}
```

**Fix recommendation:** Import `isNamedPipe` and apply the same guard pattern used at `src/cli/commands.ts:223`:
```ts
const pipeMode = isNamedPipe(this.socketPath);
if (!pipeMode && !existsSync(this.socketPath)) { ... }
```
For `isDaemonRunning()`, replace with an actual connect probe — existsSync is a poor liveness check on POSIX too (a stale `.sock` file persists after a crashed daemon).

---

## HIGH findings

### HIGH-1 — `spawn("claude", args)` will ENOENT on Windows

**File:** `src/providers/claude-cli-backend.ts:367`
**Symptom:** `claude` is installed via npm as `claude.cmd` on Windows. `child_process.spawn` without `shell: true` resolves bare commands literally — `claude` ≠ `claude.cmd` to the Win32 process loader, so the spawn fails with ENOENT and the Claude Code provider becomes unusable.

```ts
const child = spawn("claude", args, { env, stdio: ["pipe", "pipe", "pipe"] });
```

**Fix recommendation:** Use the existing `nodeToolBinary("npx")` pattern but extended for `claude`, OR use `shell: true` on Windows, OR detect platform and append `.cmd`:
```ts
const claudeBin = process.platform === "win32" ? "claude.cmd" : "claude";
const child = spawn(claudeBin, args, { env, stdio: ["pipe", "pipe", "pipe"] });
```

Same pattern recurs at `src/auth/login.ts:140, 142`, `src/providers/provider-service.ts:551`, `src/providers/discovery.ts:308`, `src/providers/claude-cli-backend.ts:429, 499`, `src/claude/hardening/telemetry.ts:105` (all bare `claude` calls).

---

### HIGH-2 — `App.tsx` clipboard hardcodes `pbcopy` (macOS only)

**File:** `src/ui/App.tsx:992, 1260`
**Symptom:** Ctrl+L "copy last response" and the message-action `copy` both call `execFileSync("pbcopy", ...)` directly. On Windows the spawn ENOENTs; the user sees only a "pbcopy unavailable" warning and the message is never copied. `clipboardCopy()` and `clipboardCopyFallback()` exist in `src/utils/platform.ts` (lines 279–331) and already handle Windows (`clip`) + Linux (`xclip`/`wl-copy`/`xsel`), but these call sites bypass them.

```ts
execFileSync("pbcopy", [], { input: lastAssistant.content, timeout: 2000 });
```

**Fix recommendation:** Replace with the platform helper:
```ts
import { clipboardCopy } from "../utils/platform.js";
const { file, argv } = clipboardCopy();
execFileSync(file, [...argv], { input: lastAssistant.content, timeout: 2000 });
```

Same anti-pattern at `src/computer-use/platform-bindings.ts:1001`, `src/daemon/kairos-rpc.ts:10418`, `src/desktop/companion-server.ts:2628`.

---

### HIGH-3 — `accuracy-boost.ts` spawns bare `npx` (ENOENT on Windows)

**File:** `src/intelligence/accuracy-boost.ts:377`
**Symptom:** `execFileAsync("npx", ["vitest", "run", ...testFiles], ...)` will fail on Windows because npm tools install as `npx.cmd`. `nodeToolBinary("npx")` in `src/utils/platform.ts:154` exists specifically for this and is used elsewhere (codebase-health.ts, App.tsx). This call site bypasses it.

```ts
const { stdout, stderr } = await execFileAsync("npx", ["vitest", "run", ...testFiles], { cwd: workingDir, timeout: 30_000 });
```

**Fix recommendation:** Use `nodeToolBinary("npx")` instead of bare `"npx"`.

---

### HIGH-4 — `validate.ts` spawns bare `npm` (ENOENT on Windows)

**File:** `src/modes/agentless/validate.ts:139`
**Symptom:** `defaultTestRunner` calls `execFileNoThrow("npm", ["test", "--silent"])`. Same root cause as HIGH-3 — Windows needs `npm.cmd`. Agentless validation mode silently fails.

**Fix recommendation:** Replace with `execFileNoThrow(nodeToolBinary("npm"), [...])`.

---

### HIGH-5 — `commandExists()` hardcodes `/` path separator + no `.exe`/`.cmd` lookup

**File:** `src/sandbox/extended-backends.ts:186`
**Symptom:** PATH lookup builds candidate paths as `${p}/${cmd}` (forward slash) and doesn't append `.exe`/`.cmd`/`.bat` extensions. On Windows, every bin in PATH is `foo.exe` and PATH entries use `\`; this function will always return false for valid binaries, breaking sandbox backend detection (kernel-sandbox, landlock, docker probes).

```ts
const paths = (process.env["PATH"] ?? "").split(getPathDelimiter());
...
const candidate = `${p}/${cmd}`;                  // ← forward slash on win32
if (fs.existsSync(candidate)) return true;
```

**Fix recommendation:** Use `path.join(p, cmd)` for the separator. For extension resolution, consult `process.env.PATHEXT` (`.COM;.EXE;.BAT;.CMD;...`) on Windows:
```ts
import { join } from "node:path";
const pathexts = process.platform === "win32"
  ? (process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT").toLowerCase().split(";")
  : [""];
for (const p of paths) {
  for (const ext of pathexts) {
    const candidate = join(p, cmd + ext);
    if (fs.existsSync(candidate)) return true;
  }
}
```

---

### HIGH-6 — Signal handlers use SIGKILL/SIGHUP which Node maps weakly on Windows

**File:** `src/index.ts:2169, 2322`, `src/ui/alt-buffer.ts:200–213`
**Symptom:** `process.kill(pid, "SIGKILL")` and `"SIGHUP"` are POSIX signals. On Windows, Node emulates SIGTERM/SIGINT but **SIGKILL is unsupported** (Node calls `TerminateProcess` which is fine for the local process but `process.kill(pid, "SIGKILL")` on a DIFFERENT pid throws "Unknown signal" on some Node versions). SIGHUP is also unsupported. Daemon stop path: `process.kill(pid, "SIGKILL")` will throw on Windows when graceful SIGTERM doesn't kill the daemon in 5s.

**Fix recommendation:** Branch on platform. On Windows, fall back to `taskkill /F /PID <pid>` for the force-kill path:
```ts
if (process.platform === "win32") {
  execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore" });
} else {
  process.kill(pid, "SIGKILL");
}
```
Remove the SIGHUP handler in alt-buffer.ts on win32 or guard with `if (process.platform !== "win32")`.

---

### HIGH-7 — CI test job runs macos-latest only; Windows tests skipped

**File:** `.github/workflows/ci.yml:21–25 vs 96–117`
**Symptom:** The `typecheck-build` job has the matrix `[ubuntu-latest, macos-latest, windows-latest]` — but the `test` job runs ONLY on `macos-latest` (line 105). Windows-specific regressions (paths, named-pipe IPC, cmd.exe quoting, `.cmd` shim resolution, `existsSync(pipePath)`) are NEVER exercised by CI. Most of CRIT-1 through CRIT-5 above would have been caught by a Windows test run.

**Fix recommendation:** Either (a) add `windows-latest` to the `test` matrix, or (b) split into a separate windows-test job that runs a curated subset (path/platform/socket/daemon-ipc test files) to keep CI minute budget reasonable. The Windows runner pool is reliable enough; the 2x cost is justified given how many platform branches exist in the codebase.

---

## MED findings

### MED-1 — Recipe YAMLs hardcode `/tmp/` paths in scripts

**Files:** `src/recipes/archon-yaml/{bug-fix,dependency-bump,pr-review,refactor,test-coverage}.yaml`
**Symptom:** All 5 archon recipes embed `/tmp/wotann-*.log` literals in `script:` keys. On Windows the recipes will write to nonexistent `/tmp` (or `C:\tmp` if it happens to exist), and subsequent steps that read those files will fail. Examples:
- `dependency-bump.yaml:7`: `"npm test 2>&1 | tee /tmp/wotann-baseline.log"`
- `pr-review.yaml:7`: `"gh pr diff $PR_NUMBER > /tmp/wotann-pr.diff"`
- `refactor.yaml:7,11,41`: multiple `/tmp/` writes

**Fix recommendation:** Recipes are user-authored YAML executed by the recipes runner. Two options:
1. Add a `${{ tempdir }}` template variable that the recipes engine expands to `os.tmpdir()` per platform — most portable, requires engine change.
2. Document a strict POSIX-only contract for archon recipes and add a runtime warning when a recipe contains `/tmp/` on Windows.

---

### MED-2 — `vision-ocr.ts` hardcodes `/opt/homebrew/bin/python3` as a candidate

**File:** `src/utils/vision-ocr.ts:104`
**Symptom:** Apple Silicon Homebrew path is hardcoded as a python3 lookup candidate. On Windows this is dead code (the function correctly probes via `where python3` first), but the resulting log message can be misleading. Low-risk because the platform.ts helper-style detection at line 87–92 already branches on `where` vs `command -v`.

**Fix recommendation:** Move the macOS-specific path into a `process.platform === "darwin"` branch.

---

### MED-3 — No runtime Node version preflight; doctor accepts Node 20+ but package requires 22.13+

**File:** `src/cli/commands.ts:209` vs `package.json:24`
**Symptom:** package.json `engines.node` is `>=22.13.0`. install.ps1 enforces `>=22`. But `wotann doctor` only flags Node `<20` as a problem (line 209: `ok: majorVersion >= 20`). A user on Node 20.x or 21.x will:
1. Get an `EBADENGINE` warning from npm during install (the source of the user's "unsupported engine" report).
2. Pass `wotann doctor` cleanly.
3. Hit obscure runtime errors when WOTANN uses Node 22-only APIs.

The CLI also has NO preflight check that runs BEFORE module loading — if the user's Node is too old to even parse the bundle, they get a cryptic SyntaxError instead of a friendly "WOTANN requires Node 22.13+".

**Fix recommendation:** Two changes:
1. Sync `commands.ts:209` to check `>= 22` (matching the engines field).
2. Add a 5-LOC preflight at the very top of `dist/index.js` before any imports:
```js
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`WOTANN requires Node 22.13+, got ${process.version}. Upgrade: https://nodejs.org`);
  process.exit(1);
}
```
This is the most likely root cause of the user's "unsupported engine" report — npm prints that warning at install time but the user can still proceed.

---

### MED-4 — `init-snippets.ts` shows POSIX rc file paths to Windows users

**File:** `src/ui/terminal-blocks/init-snippets.ts:154, 162, 171`
**Symptom:** Onboarding shows the user instructions to add lines to `~/.zshrc`, `~/.bashrc`, or `~/.config/fish/config.fish`. On Windows these files don't exist; the user is told to edit a file they don't have. Should branch on platform and show PowerShell profile path (`$PROFILE`) on Windows.

**Fix recommendation:** Add a Windows branch that points to `$PROFILE` (PowerShell) and/or `cmd /K` registry-based AutoRun. Detect `process.platform === "win32"` and show the appropriate guidance.

---

### MED-5 — `onboarding-screens.tsx` shows POSIX backup path

**File:** `src/cli/onboarding-screens.tsx:785`
**Symptom:** Migration backup path displayed as `~/.wotann/.legacy/` — the `~/` glyph doesn't render meaningfully to Windows users. They expect `%USERPROFILE%\.wotann\.legacy\` or `C:\Users\<name>\.wotann\.legacy\`. Pure UX — code-wise the resolved path is correct.

**Fix recommendation:** Use the actual resolved path from `resolveWotannHome()` so the user sees the real location, not a tilde-shorthand.

---

### MED-6 — `bash-arity-policy.ts` etc. assume Unix command names exclusively

**Files:** Multiple security/intelligence modules treat command names like `chmod`, `chown`, `sudo`, `which` as the canonical commands. Symptom is minor: a malicious command on Windows using `cacls` or `runas` may not be classified. Not a Windows-can't-run-WOTANN issue but a Windows-security-policies-are-weaker issue.

**Fix recommendation:** Add Windows equivalents to the classifier tables when running on Windows (`cacls`, `icacls`, `runas`, `where`, etc.).

---

## LOW findings

### LOW-1 — Doctor's Node check says "requires ≥20" — out of date

**File:** `src/cli/commands.ts:210`
**Symptom:** `detail: ${nodeVersion} (requires ≥20)` is stale relative to package.json's `>=22.13.0`. Cosmetic but misleading.

**Fix recommendation:** Update string to `(requires ≥22.13.0)` and bump the check to `majorVersion >= 22` per MED-3.

---

### LOW-2 — Single-Executable-Application (SEA) build untested on Windows

**File:** `sea.config.json` + `dist-cjs/index.cjs`
**Symptom:** SEA config exists and `dist-cjs/index.cjs` builds. No CI job exercises `node --experimental-sea-config sea.config.json` on Windows — the `windows-latest` typecheck-build job doesn't include SEA postprocessing or smoke-test the binary. If WOTANN ships a Windows SEA binary in a release, it's never been verified.

**Fix recommendation:** Add a Windows SEA build smoke test to release.yml (run `wotann --version` against the compiled `.exe`).

---

### LOW-3 — File watcher works on Windows but inotify path comments hint at incomplete testing

**File:** `src/daemon/file-watcher.ts:16, 19`
**Symptom:** The watcher correctly uses `fs.watch(..., { recursive: true })` on Windows (ReadDirectoryChangesW). However the testing comments only mention macOS/Linux empirical observations. No evidence the chokidar-free implementation has been exercised against Windows path quirks (UNC paths, long paths >260 chars, junction points).

**Fix recommendation:** Add a Windows-specific test that creates files inside a workspace and asserts the events fire.

---

### LOW-4 — `auth/oauth-server.ts` `openBrowser` uses bare `"cmd"` and `"open"` (works but inconsistent)

**File:** `src/auth/oauth-server.ts:65–72`
**Symptom:** OauthServer has its own openBrowser implementation that mirrors what `src/utils/platform.ts:urlOpener()` already does (lines 229–253), including the Windows `cmd /c start "" <url>` quirk. Two divergent implementations means future fixes go to one and not the other. The platform.ts version also has a stricter URL validator that rejects shell-meta characters.

**Fix recommendation:** Delete the inline `openBrowser` and import `urlOpener` from `src/utils/platform.ts`.

---

### LOW-5 — Detached spawn on Windows has different semantics

**File:** `src/index.ts:6625`, `src/desktop/companion-server.ts:1228, 1241`
**Symptom:** `detached: true` on Windows uses `DETACHED_PROCESS` not `setsid`. The daemon spawn relies on this for ownership detachment which mostly works, but the parent CLI must call `child.unref()` AND avoid a `stdio` of `"inherit"` for the detach to actually take. Current code does `stdio: "ignore"` + `child.unref()` so it's fine — but the contract is fragile.

**Fix recommendation:** Add an explicit comment that `windowsHide: true` may be needed on Windows to avoid a flash of a console window when the daemon spawns. Test on a fresh Win 11 install.

---

### LOW-6 — `npx wotann` cold-launch on Windows: no observed failure mode in source

**File:** `package.json:8` (bin field), `dist/index.js:1` (shebang)
**Symptom:** `bin: { "wotann": "dist/index.js" }` paired with `#!/usr/bin/env node` shebang. npm on Windows generates a `wotann.cmd` shim that does `node "%~dp0\node_modules\wotann\dist\index.js" %*` — this works. The flow `npx wotann` on a fresh Windows machine should work assuming Node 22.13+ is installed. The user's "unsupported engine" report is most consistent with the Node version check (see MED-3) rather than the bin/shebang mechanism.

**Fix recommendation:** No code change needed. Document in install.ps1 that `npx wotann@latest` is also a supported launch path.

---

### LOW-7 — `terminal-setup.ts` recognizes Windows Terminal (WT_SESSION) but no fallback for old conhost

**File:** `src/ui/terminal-setup.ts:119–120`
**Symptom:** Windows Terminal is detected via `WT_SESSION`. Users on old `conhost.exe` (default cmd.exe before Win 11 22H2) won't have that env var and fall into the default branch which may not enable kitty/sixel correctly — actually a good thing since conhost doesn't support those, but the silent fallback may make features look broken. No bug, just a UX consideration.

**Fix recommendation:** When `process.platform === "win32"` and `WT_SESSION` is absent, log a one-liner advising the user to install Windows Terminal for the full experience. Skip kitty graphics + bracketed paste + OSC 133 on the conhost path.

---

### LOW-8 — `install.sh` rejects Windows (correct), but `install.ps1` lives at repo root with no README pointer

**File:** `install.sh:35` (`*) echo Unsupported OS: $OS_NAME; exit 1`), `install.ps1` (no README reference)
**Symptom:** README.md does not document `install.ps1` or the `irm | iex` Windows install command. A Windows user landing on the repo will see `install.sh` only and may try to run it under WSL or Git Bash, getting confusing results.

**Fix recommendation:** Add a "Windows install" section to README.md showing the PowerShell one-liner from install.ps1's USAGE block.

---

## Summary table

| Severity | Count | Most-impactful |
|---|---|---|
| CRIT | 5 | unified-exec `-c` flag on cmd.exe, named-pipe existsSync false-negatives in IPC |
| HIGH | 7 | bare `claude`/`npx`/`npm`/`pbcopy` spawns, no Windows test matrix in CI |
| MED | 6 | `/tmp/` recipe paths, Node version preflight missing, doctor stale check |
| LOW | 8 | SEA untested on Win, README missing Windows install docs |

## Recommended fix order

1. **MED-3 first** — the user's reported "unsupported engine" error most likely came from the engines mismatch + doctor's stale Node 20 check. A preflight + corrected doctor check is the cheapest hit (~10 LOC) and unblocks reporting.
2. **CRIT-1, CRIT-2, CRIT-5** — these break daemon IPC + the unified exec session, which is the foundation of every interactive command. Each is a 1–3 LOC change.
3. **HIGH-7** — add Windows to the `test` matrix in CI so future regressions are caught. The other HIGH items are bin-resolution issues that are easy to fix individually once the test matrix flags them.
4. **CRIT-3, CRIT-4** — symmetric named-pipe fixes once the pattern is established by CRIT-2/CRIT-5.
5. **HIGH-1 through HIGH-6** — apply the platform.ts helpers (nodeToolBinary, clipboardCopy, urlOpener) consistently. Most are 1–2 LOC replacements.
6. **MED + LOW** — sweep as time permits.

Total estimated effort to take WOTANN from "broken on Windows" to "feature-parity on Windows" is approximately 6–10 hours of focused work plus CI runtime to validate.

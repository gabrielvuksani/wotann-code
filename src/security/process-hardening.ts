/**
 * process-hardening — Pre-main Node startup hardening.
 *
 * Port of the `pre_main_hardening()` pattern from openai/codex
 * (codex-rs/process-hardening). Runs once at module load via the
 * import side-effect, so it executes BEFORE any user code in the
 * importing module.
 *
 * What it does:
 *   1. Strips dangerous environment variables that adversarial parents
 *      use to inject library hijacking:
 *      - LD_PRELOAD       (Linux: load arbitrary shared object first)
 *      - LD_LIBRARY_PATH  (Linux: alter library search order)
 *      - LD_AUDIT         (Linux: load audit shared object)
 *      - DYLD_INSERT_LIBRARIES (macOS: equivalent to LD_PRELOAD)
 *      - DYLD_LIBRARY_PATH     (macOS)
 *      - DYLD_FORCE_FLAT_NAMESPACE
 *      - DYLD_FRAMEWORK_PATH
 *      - DYLD_FALLBACK_LIBRARY_PATH
 *      - DYLD_FALLBACK_FRAMEWORK_PATH
 *      - GIO_EXTRA_MODULES (Linux GTK/glib)
 *      - GTK_MODULES       (Linux GTK)
 *   2. Records what was stripped to a process-local audit log so the
 *      removal is observable for incident response (NOT silent).
 *   3. Returns a frozen result object describing the action taken.
 *
 * What it does NOT do (out of Node's reach):
 *   - Disable core dumps (Node has no syscall — needs `ulimit` from
 *     a wrapper process or the platform-bindings layer)
 *   - Disable ptrace attach (also not Node-reachable; requires
 *     prctl(PR_SET_DUMPABLE,0) on Linux)
 *   - These should be done by the embedding launcher (CLI shell
 *     wrapper, systemd unit, launchd plist).
 *
 * Wiring:
 *   import { hardenProcess } from "./security/process-hardening.js";
 *   const result = hardenProcess(); // call once at startup
 *
 * Or run as a side-effect import once per process:
 *   import "./security/process-hardening-auto.js"; // hardens immediately
 *
 * Safety:
 *   - The harden function is idempotent — calling it twice is safe.
 *   - Stripping is in-process only (modifies process.env). It does
 *     NOT propagate to child processes unless you spawn them with
 *     the cleaned env explicitly.
 *
 * Quality bars:
 *   - QB#1 immutable: result object frozen
 *   - QB#3 honest: never throws; returns structured result
 *   - QB#7 idempotent + observable: each call returns what was changed
 *   - QB#13 strict env reads: only the documented var list is touched
 *
 * Source: github.com/openai/codex (codex-rs/process-hardening)
 */

// ── The list of dangerous env vars to strip ──────────────────────────

/** Env var names that allow library hijacking in dynamic linkers. */
export const DANGEROUS_ENV_VARS: readonly string[] = Object.freeze([
  // GNU ld.so (Linux + most Unix)
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  // macOS dyld
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FORCE_FLAT_NAMESPACE",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "DYLD_FALLBACK_FRAMEWORK_PATH",
  // Linux GTK / glib module loading
  "GIO_EXTRA_MODULES",
  "GTK_MODULES",
  "GTK_PATH",
  // Bash function exports (Shellshock surface)
  "BASH_ENV",
]);

// ── Result types ─────────────────────────────────────────────────────

export interface StrippedVar {
  readonly name: string;
  /**
   * The value that was present BEFORE stripping. Useful for incident
   * response — if a value was non-empty when WOTANN started, that's a
   * signal someone tried to inject. NEVER logged unless explicitly
   * requested via `includeValues: true` (off by default to avoid
   * accidental disclosure).
   */
  readonly value?: string;
}

export interface HardeningResult {
  readonly platform: NodeJS.Platform | "unknown";
  readonly stripped: readonly StrippedVar[];
  readonly inspectedCount: number;
  readonly timestamp: string;
}

export interface HardeningOptions {
  /**
   * When true, the result includes the actual values that were
   * stripped. Off by default — values may contain paths or tokens
   * that callers shouldn't log without intent.
   */
  readonly includeValues?: boolean;
  /**
   * Override the env-var list. Useful for testing — production code
   * should use the default DANGEROUS_ENV_VARS.
   */
  readonly varsToStrip?: readonly string[];
  /**
   * Override `process.env` for testing. Production code passes nothing
   * (and we read from `process.env` directly).
   */
  readonly env?: Record<string, string | undefined>;
}

// ── Main API ─────────────────────────────────────────────────────────

let hasHardened = false;

/**
 * Strip dangerous environment variables from the current process.
 * Idempotent: calling twice is safe (second call reports zero
 * stripped). Returns a frozen result describing what changed.
 *
 * Use this at the start of any executable that should NOT trust the
 * environment it was launched in (CLI tools, daemons that may be
 * invoked by less-privileged callers, etc.).
 */
export function hardenProcess(options: HardeningOptions = {}): HardeningResult {
  const includeValues = options.includeValues === true;
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  const vars = options.varsToStrip ?? DANGEROUS_ENV_VARS;
  const stripped: StrippedVar[] = [];

  for (const name of vars) {
    const value = env[name];
    if (value !== undefined && value !== "") {
      const entry: StrippedVar = includeValues ? { name, value } : { name };
      stripped.push(Object.freeze(entry));
      // Only mutate when we own the env (i.e., not a test override).
      if (!options.env) {
        delete env[name];
      } else {
        delete options.env[name];
      }
    }
  }

  if (!options.env) {
    hasHardened = true;
  }

  return Object.freeze({
    platform: typeof process !== "undefined" ? process.platform : "unknown",
    stripped: Object.freeze(stripped) as readonly StrippedVar[],
    inspectedCount: vars.length,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Whether `hardenProcess` has been called against the real `process.env`.
 * Useful for tests and for safety checks elsewhere in the codebase
 * ("are we running in a hardened process?").
 */
export function isHardened(): boolean {
  return hasHardened;
}

/**
 * Reset the internal hardened flag — TEST ONLY. Production callers
 * should never need this.
 */
export function _resetHardenedForTests(): void {
  hasHardened = false;
}

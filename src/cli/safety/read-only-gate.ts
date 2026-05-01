/**
 * Read-only safety gate — refuse mutations from the CLI when the
 * user opts in via flag/env. Inspired by wacli f6a9454.
 *
 * MOTIVATION
 *
 * With multiple WOTANN-touching CLIs (`wotann compute`, `wotann
 * agents`, `wotann clip`, `wotann xfer`, `wotann hooks profile`,
 * `wotann memory`, `wotann snip`), each command writes to the
 * shared SQLite/Engram/`.wotann` store. On CI runners, in worktree
 * Pyramids, or in classroom demos, users want a fast assertion
 * that "running this command will NEVER mutate state" — useful for
 * dry-runs, audit traces, or just for peace of mind in an unfamiliar
 * working tree.
 *
 * USAGE
 *
 *   import { isReadOnly, requireWritable } from "./safety/read-only-gate.js";
 *
 *   // At the top of any mutating command:
 *   requireWritable("wotann compute start");
 *   // → throws ReadOnlyViolation if --read-only is in argv OR
 *   //   WOTANN_READONLY=1 is in env. Caller's exit-1 handler
 *   //   prints the friendly message + the command name.
 *
 *   // For programmatic detection:
 *   if (isReadOnly()) {
 *     console.error("read-only mode active — skipping write");
 *     return;
 *   }
 *
 * QUALITY BARS
 *   - QB#3 honest stubs: requireWritable() throws a typed error;
 *     callers can't accidentally proceed with a mutation.
 *   - QB#7 per-call state: read-only is determined by argv/env at
 *     call time. No module-level cache that could go stale across
 *     forked subprocesses.
 *   - QB#13 env-guard friendly: env-var check is opt-in (default
 *     false), and the function accepts an env override for tests.
 */

/**
 * Detect whether the current process is in read-only mode. Checks:
 *   1. argv contains `--read-only`
 *   2. WOTANN_READONLY env var is non-empty (and not "0", "false")
 *
 * Pure function — no side effects, no cache. Each call re-reads
 * argv/env so that a subprocess that flips the env var sees the
 * new value immediately.
 */
export function isReadOnly(opts?: {
  readonly argv?: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): boolean {
  const argv = opts?.argv ?? process.argv;
  const env = opts?.env ?? process.env;

  if (argv.includes("--read-only")) return true;

  const flag = env["WOTANN_READONLY"];
  if (typeof flag !== "string" || flag.length === 0) return false;
  if (flag === "0" || flag.toLowerCase() === "false") return false;
  return true;
}

/**
 * Typed error thrown when a mutating call site is invoked in
 * read-only mode. Callers can `instanceof` check + render the
 * `commandName` in their exit-1 handler.
 */
export class ReadOnlyViolation extends Error {
  readonly commandName: string;
  constructor(commandName: string) {
    super(
      `read-only mode active (--read-only or WOTANN_READONLY=1) — refusing to run "${commandName}" because it would mutate state. Drop the flag/env to enable writes.`,
    );
    this.commandName = commandName;
    this.name = "ReadOnlyViolation";
  }
}

/**
 * Refuse to proceed when the process is in read-only mode. Throws
 * a typed `ReadOnlyViolation` so callers can convert to a clean
 * exit-1 with their own messaging style.
 *
 * Use AT THE TOP of any command that writes to disk, mutates the
 * SQLite store, or pushes data to the daemon for persisted state.
 * Example: `wotann compute start`, `wotann agents submit`, `wotann
 * memory delete`, `wotann hooks profile`.
 *
 * It's safe to call this AFTER reading argv/env (argv contains
 * the parent CLI's flags by default).
 */
export function requireWritable(
  commandName: string,
  opts?: {
    readonly argv?: ReadonlyArray<string>;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): void {
  if (isReadOnly(opts)) {
    throw new ReadOnlyViolation(commandName);
  }
}

/**
 * Helper to wrap a CLI action so a `ReadOnlyViolation` exits 1 with
 * a chalk.red friendly message instead of an uncaught throw. Optional
 * — callers that already have an outer try/catch can skip this.
 */
export async function withReadOnlyGuard<T>(
  commandName: string,
  fn: () => Promise<T> | T,
): Promise<T | undefined> {
  try {
    requireWritable(commandName);
    return await fn();
  } catch (err) {
    if (err instanceof ReadOnlyViolation) {
      // Lazy-import chalk so callers in non-CLI contexts don't pay
      // the import cost.
      const { default: chalk } = await import("chalk");
      console.error(chalk.red(err.message));
      process.exitCode = 1;
      return undefined;
    }
    throw err;
  }
}

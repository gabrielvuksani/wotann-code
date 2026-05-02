/**
 * no-change-timeout — kill stuck sandbox processes that emit no output (deer-flow 189b824).
 *
 * Background: bytedance/deer-flow's `aio_sandbox` was using the upstream
 * agent_sandbox library's hard-coded 120s timeout. Long-running but
 * progressing builds got killed prematurely; truly stuck processes ran
 * out the wall clock instead of being cut early. The 189b824 fix passes
 * a `no_change_timeout` through to the sandbox runner — kill the process
 * if no stdout/stderr arrived in N ms.
 *
 * This module ports the WRAPPER LOGIC. The actual sandbox-runner function
 * is supplied by the caller; we just wrap it with a no-change timer.
 *
 * Design:
 *   - Pure higher-order function: `(runFn, options) → wrappedFn`.
 *   - Side effects (timer scheduling, kill signal) are delegated to the
 *     caller-supplied `clock` and `kill` hooks. This keeps the helper
 *     fully unit-testable with fake timers.
 *   - The wrapped fn returns a Promise resolving to the original result
 *     OR rejecting with `NoChangeTimeoutError` when triggered.
 *   - Each output event resets the timer; the wall-clock budget is
 *     unaffected by total runtime, only by quiescent time.
 *
 * Ported from: bytedance/deer-flow commit 189b824 (aio_sandbox).
 */

// ── Public types ─────────────────────────────────────────

export interface SandboxRunResult {
  /** Process exit code; non-zero means failure. */
  readonly exitCode: number;
  /** Captured stdout. */
  readonly stdout: string;
  /** Captured stderr. */
  readonly stderr: string;
}

export type OutputListener = (chunk: string, stream: "stdout" | "stderr") => void;

export interface SandboxRunHandle {
  /** Resolves when the underlying process exits. */
  readonly result: Promise<SandboxRunResult>;
  /**
   * Kill the running process. Implementation may resolve synchronously
   * or wait for the process to actually exit; we don't rely on either.
   */
  readonly kill: (signal: string) => void;
  /**
   * Subscribe to output events. The wrapper calls this once per call
   * to install a no-change resetter.
   */
  readonly onOutput: (listener: OutputListener) => void;
}

export type SandboxRunFn<TArgs extends readonly unknown[]> = (...args: TArgs) => SandboxRunHandle;

export interface ClockHandle {
  readonly clear: () => void;
}

export interface Clock {
  /** Schedule `cb` after `ms` and return a clearable handle. */
  readonly setTimeout: (cb: () => void, ms: number) => ClockHandle;
}

export interface NoChangeTimeoutOptions {
  /** Timeout in ms. Must be > 0. */
  readonly noChangeTimeoutMs: number;
  /**
   * Signal sent to the child on timeout. Default: "SIGKILL" — matches
   * deer-flow's choice (SIGTERM is unreliable on stuck processes).
   */
  readonly killSignal?: string;
  /** Optional clock override (for tests). */
  readonly clock?: Clock;
}

export class NoChangeTimeoutError extends Error {
  readonly noChangeTimeoutMs: number;
  constructor(noChangeTimeoutMs: number) {
    super(`no output for ${noChangeTimeoutMs}ms — process killed`);
    this.name = "NoChangeTimeoutError";
    this.noChangeTimeoutMs = noChangeTimeoutMs;
  }
}

// ── Real-clock fallback ──────────────────────────────────

const REAL_CLOCK: Clock = {
  setTimeout: (cb, ms) => {
    const handle = setTimeout(cb, ms);
    return { clear: () => clearTimeout(handle) };
  },
};

// ── Public API ──────────────────────────────────────────

/**
 * Wrap an existing sandbox-runner fn so it kills the child when no
 * stdout/stderr has arrived within `noChangeTimeoutMs`.
 *
 *   - On output: reset the timer.
 *   - On timeout: send `killSignal`, reject with `NoChangeTimeoutError`.
 *   - On clean exit: clear the timer, pass through the original result.
 */
export function withNoChangeTimeout<TArgs extends readonly unknown[]>(
  runner: SandboxRunFn<TArgs>,
  options: NoChangeTimeoutOptions,
): SandboxRunFn<TArgs> {
  if (
    typeof options.noChangeTimeoutMs !== "number" ||
    !Number.isFinite(options.noChangeTimeoutMs) ||
    options.noChangeTimeoutMs <= 0
  ) {
    throw new Error("noChangeTimeoutMs must be a positive finite number");
  }
  const clock = options.clock ?? REAL_CLOCK;
  const killSignal = options.killSignal ?? "SIGKILL";
  const ms = options.noChangeTimeoutMs;

  return (...args: TArgs): SandboxRunHandle => {
    const handle = runner(...args);
    let timer: ClockHandle | null = null;
    let timedOut = false;
    let settled = false;

    const arm = (): void => {
      if (settled) return;
      if (timer !== null) timer.clear();
      timer = clock.setTimeout(() => {
        timedOut = true;
        try {
          handle.kill(killSignal);
        } catch {
          // Caller's kill is best-effort; we still reject below.
        }
      }, ms);
    };

    handle.onOutput(() => {
      arm();
    });
    arm();

    const result: Promise<SandboxRunResult> = handle.result.then(
      (r) => {
        settled = true;
        if (timer !== null) timer.clear();
        if (timedOut) throw new NoChangeTimeoutError(ms);
        return r;
      },
      (e: unknown) => {
        settled = true;
        if (timer !== null) timer.clear();
        if (timedOut) throw new NoChangeTimeoutError(ms);
        throw e;
      },
    );

    return {
      result,
      kill: handle.kill,
      onOutput: handle.onOutput,
    };
  };
}

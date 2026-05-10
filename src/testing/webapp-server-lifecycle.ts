/**
 * Web-app server lifecycle helper — TypeScript port of the
 * `with_server.py` pattern from anthropics/skills/webapp-testing.
 *
 * Spawns a dev/test server as a subprocess, waits for it to become
 * available (TCP probe or HTTP GET), yields a structured handle to
 * the caller, and tears down with SIGTERM → grace period → SIGKILL.
 *
 * Honest-stub: all entry points return tagged `{ok, ...}` results;
 * never throws on caller-controllable failure modes (bad command,
 * port-never-ready, fn rejection inside withServer).
 *
 * Composes node:child_process — does NOT reimplement spawn/kill.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { connect as netConnect, type Socket } from "node:net";

// -- Types -------------------------------------------------------------------

export interface ServerLifecycleConfig {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Probes localhost:port for connectability via TCP. */
  readonly waitForPort?: number;
  /** Probes URL for HTTP 200. Either this or waitForPort, not both required. */
  readonly waitForUrl?: string;
  /** Default 30000. */
  readonly readyTimeoutMs?: number;
  /** Default 250. */
  readonly readyPollMs?: number;
  /** Default 5000. SIGTERM grace before SIGKILL. */
  readonly gracefulShutdownMs?: number;
  /** Default true. Capture stdout/stderr in memory. */
  readonly captureOutput?: boolean;
}

export interface ServerHandle {
  readonly pid: number;
  readonly port?: number;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly stop: () => Promise<void>;
  readonly waitExit: () => Promise<{
    exitCode: number | null;
    signal: string | null;
  }>;
}

export type StartServerResult =
  | { readonly ok: true; readonly handle: ServerHandle }
  | { readonly ok: false; readonly error: string };

export type WithServerResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: string;
      readonly stdout?: string;
      readonly stderr?: string;
    };

// -- Defaults ----------------------------------------------------------------

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const DEFAULT_READY_POLL_MS = 250;
const DEFAULT_GRACEFUL_SHUTDOWN_MS = 5_000;

// -- Public API --------------------------------------------------------------

/**
 * Start a server subprocess and wait until it is ready.
 *
 * Returns a tagged result; never throws.
 */
export async function startServer(config: ServerLifecycleConfig): Promise<StartServerResult> {
  const captureOutput = config.captureOutput ?? true;
  const readyTimeoutMs = config.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const readyPollMs = config.readyPollMs ?? DEFAULT_READY_POLL_MS;
  const gracefulShutdownMs = config.gracefulShutdownMs ?? DEFAULT_GRACEFUL_SHUTDOWN_MS;

  let child: ChildProcess;
  try {
    child = spawn(config.command, [...(config.args ?? [])], {
      cwd: config.cwd,
      env: config.env ? { ...process.env, ...config.env } : process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    return {
      ok: false,
      error: `spawn failed: ${(err as Error).message}`,
    };
  }

  // Output buffers must be mutable internally but exposed via getter
  // (immutability boundary at the API surface, per QB#1).
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  if (captureOutput) {
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => stdoutChunks.push(c));
    child.stderr?.on("data", (c: string) => stderrChunks.push(c));
  }

  // Track exit so waitExit() can resolve and stop() can know.
  let exitInfo: { exitCode: number | null; signal: string | null } | null = null;
  const exitWaiters: Array<(info: { exitCode: number | null; signal: string | null }) => void> = [];
  child.once("exit", (code, signal) => {
    exitInfo = { exitCode: code, signal };
    for (const w of exitWaiters) w(exitInfo);
    exitWaiters.length = 0;
  });

  // Detect immediate spawn failure (e.g. ENOENT) — `error` fires before exit.
  let spawnError: string | null = null;
  child.once("error", (err) => {
    spawnError = (err as Error).message;
    if (!exitInfo) {
      exitInfo = { exitCode: null, signal: null };
      for (const w of exitWaiters) w(exitInfo);
      exitWaiters.length = 0;
    }
  });

  const handle: ServerHandle = makeHandle({
    child,
    port: config.waitForPort,
    stdoutChunks,
    stderrChunks,
    gracefulShutdownMs,
    getExitInfo: () => exitInfo,
    addExitWaiter: (w) => exitWaiters.push(w),
  });

  // Wait for readiness. If neither waitForPort nor waitForUrl set,
  // we just confirm the process didn't immediately exit/error.
  if (config.waitForPort === undefined && config.waitForUrl === undefined) {
    // Give the spawn a microtask to surface ENOENT.
    await new Promise((r) => setImmediate(r));
    if (spawnError !== null) {
      return { ok: false, error: `spawn error: ${spawnError}` };
    }
    if (exitInfo !== null) {
      const info = exitInfo as {
        exitCode: number | null;
        signal: string | null;
      };
      return {
        ok: false,
        error: `process exited before ready (code=${info.exitCode}, signal=${info.signal})`,
      };
    }
    return { ok: true, handle };
  }

  const ready = await waitForReady({
    waitForPort: config.waitForPort,
    waitForUrl: config.waitForUrl,
    readyTimeoutMs,
    readyPollMs,
    isProcessAlive: () => exitInfo === null && spawnError === null,
  });

  if (!ready.ok) {
    // Clean up the still-running (or just-failed) child before returning.
    await handle.stop();
    if (spawnError !== null) {
      return { ok: false, error: `spawn error: ${spawnError}` };
    }
    return { ok: false, error: ready.error };
  }

  return { ok: true, handle };
}

/**
 * Run `fn` with a started server, then guarantee teardown.
 *
 * Captures fn's return value on success. On any failure (start, fn
 * rejection, fn throw), returns ok:false with stdout/stderr for
 * diagnosis. Teardown happens in `finally` semantics.
 */
export async function withServer<T>(
  config: ServerLifecycleConfig,
  fn: (handle: ServerHandle) => Promise<T>,
): Promise<WithServerResult<T>> {
  const started = await startServer(config);
  if (!started.ok) {
    return { ok: false, error: started.error };
  }
  const { handle } = started;

  try {
    const value = await fn(handle);
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: `fn threw: ${(err as Error).message}`,
      stdout: handle.stdout(),
      stderr: handle.stderr(),
    };
  } finally {
    await handle.stop();
  }
}

// -- Internal helpers --------------------------------------------------------

interface MakeHandleArgs {
  readonly child: ChildProcess;
  readonly port: number | undefined;
  readonly stdoutChunks: readonly string[];
  readonly stderrChunks: readonly string[];
  readonly gracefulShutdownMs: number;
  readonly getExitInfo: () => {
    exitCode: number | null;
    signal: string | null;
  } | null;
  readonly addExitWaiter: (
    w: (info: { exitCode: number | null; signal: string | null }) => void,
  ) => void;
}

function makeHandle(args: MakeHandleArgs): ServerHandle {
  const {
    child,
    port,
    stdoutChunks,
    stderrChunks,
    gracefulShutdownMs,
    getExitInfo,
    addExitWaiter,
  } = args;

  let stopCalled = false;

  const waitExit = (): Promise<{
    exitCode: number | null;
    signal: string | null;
  }> =>
    new Promise((resolve) => {
      const existing = getExitInfo();
      if (existing !== null) {
        resolve(existing);
        return;
      }
      addExitWaiter(resolve);
    });

  const stop = async (): Promise<void> => {
    if (stopCalled) {
      // Idempotent — second caller waits for the same exit.
      await waitExit();
      return;
    }
    stopCalled = true;

    if (getExitInfo() !== null) {
      return;
    }

    // SIGTERM first.
    try {
      child.kill("SIGTERM");
    } catch {
      // Already dead — fall through.
    }

    // Wait up to gracefulShutdownMs.
    const exited = await Promise.race([
      waitExit().then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), gracefulShutdownMs)),
    ]);

    if (!exited) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already dead.
      }
      await waitExit();
    }
  };

  const handle: ServerHandle = {
    pid: child.pid ?? -1,
    ...(port !== undefined ? { port } : {}),
    stdout: () => stdoutChunks.join(""),
    stderr: () => stderrChunks.join(""),
    stop,
    waitExit,
  };
  // Freeze to enforce QB#1 (immutable struct; functions are accessors).
  return Object.freeze(handle);
}

interface WaitForReadyArgs {
  readonly waitForPort: number | undefined;
  readonly waitForUrl: string | undefined;
  readonly readyTimeoutMs: number;
  readonly readyPollMs: number;
  readonly isProcessAlive: () => boolean;
}

async function waitForReady(
  args: WaitForReadyArgs,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const start = Date.now();
  const deadline = start + args.readyTimeoutMs;

  while (Date.now() < deadline) {
    if (!args.isProcessAlive()) {
      return {
        ok: false,
        error: "process exited before becoming ready",
      };
    }

    if (args.waitForPort !== undefined) {
      if (await probePort("127.0.0.1", args.waitForPort)) {
        return { ok: true };
      }
    } else if (args.waitForUrl !== undefined) {
      if (await probeHttp(args.waitForUrl)) {
        return { ok: true };
      }
    }

    await sleep(args.readyPollMs);
  }

  const target =
    args.waitForPort !== undefined ? `port ${args.waitForPort}` : `url ${args.waitForUrl}`;
  return {
    ok: false,
    error: `timeout after ${args.readyTimeoutMs}ms waiting for ${target}`,
  };
}

function probePort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (v: boolean, sock?: Socket): void => {
      if (settled) return;
      settled = true;
      try {
        sock?.destroy();
      } catch {
        // ignore
      }
      resolve(v);
    };

    const sock = netConnect({ host, port });
    // Small probe timeout — must be < readyPollMs for tight loops.
    sock.setTimeout(1_000);
    sock.once("connect", () => settle(true, sock));
    sock.once("error", () => settle(false, sock));
    sock.once("timeout", () => settle(false, sock));
  });
}

async function probeHttp(url: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1_000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      return res.status === 200;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * sandbox CLI command — thin wrapper around `sandbox-rpc.ts`.
 *
 * The legacy `wotann sandbox list` and `wotann sandbox exec` flows are
 * defined inline in `src/index.ts`. This module is the new home for
 * sandbox CLI logic — it shares its handlers with the daemon RPC
 * layer (`src/daemon/rpc-handlers/sandbox-rpc.ts`) so a single
 * implementation drives every surface (TUI, Desktop, iOS).
 *
 * Why a wrapper rather than a full command? `index.ts` is on the
 * "do not touch" list for this PR, so this file delivers the shared
 * handler entry points that the daemon now exposes via RPC. A future
 * patch can flip `index.ts` to call into `runSandboxList` /
 * `runSandboxExec` instead of duplicating the wiring.
 *
 * Surface contract:
 *   - `runSandboxList()` returns a printable table for `--json=false`
 *     and the raw envelope when `--json=true`.
 *   - `runSandboxExec(opts)` accepts the same shape the daemon RPC
 *     handler uses so callers can drive both paths from the same
 *     options object.
 */

import { registerSandboxHandlers, type Handler } from "../../daemon/rpc-handlers/sandbox-rpc.js";

// ── Local registry ───────────────────────────────────────

const handlers = new Map<string, Handler>();
registerSandboxHandlers(handlers);

// ── Public CLI entry points ──────────────────────────────

export interface SandboxListCliOptions {
  readonly json?: boolean;
}

export interface SandboxListLine {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly available: boolean;
  readonly availabilityReason: string;
  readonly isolation: string;
}

/**
 * Drive `sandbox.list` through the same handler the daemon exposes.
 * Returns the raw backends list — callers (CLI / Desktop / iOS) own
 * their own rendering.
 */
export async function runSandboxList(): Promise<readonly SandboxListLine[]> {
  const handler = handlers.get("sandbox.list");
  if (!handler) {
    throw new Error("sandbox.list handler unregistered (internal bug)");
  }
  const raw = (await handler({})) as {
    backends: ReadonlyArray<{
      name: string;
      label: string;
      description: string;
      available: boolean;
      availabilityReason: string;
      isolation: string;
    }>;
  };
  return raw.backends.map((b) => ({
    name: b.name,
    label: b.label,
    description: b.description,
    available: b.available,
    availabilityReason: b.availabilityReason,
    isolation: b.isolation,
  }));
}

export interface SandboxExecCliOptions {
  readonly command: string;
  readonly backend?: string;
  readonly workingDir?: string;
  readonly timeoutMs?: number;
}

export interface SandboxExecCliResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly routedTo: string | null;
  readonly chain: readonly string[];
}

/**
 * Drive `sandbox.exec` through the same handler the daemon exposes.
 * The daemon and the CLI now share one execution path — divergence is
 * impossible because both call into the same handler.
 */
export async function runSandboxExec(opts: SandboxExecCliOptions): Promise<SandboxExecCliResult> {
  const handler = handlers.get("sandbox.exec");
  if (!handler) {
    throw new Error("sandbox.exec handler unregistered (internal bug)");
  }
  const params: Record<string, unknown> = { command: opts.command };
  if (opts.backend !== undefined) params["backend"] = opts.backend;
  if (opts.workingDir !== undefined) params["workingDir"] = opts.workingDir;
  if (opts.timeoutMs !== undefined) params["timeoutMs"] = opts.timeoutMs;
  const result = (await handler(params)) as SandboxExecCliResult;
  return result;
}

// ── Test-only ────────────────────────────────────────────

export const _testOnly = { handlers } as const;

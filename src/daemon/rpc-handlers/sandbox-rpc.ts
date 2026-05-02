/**
 * sandbox-rpc — daemon RPC handlers for `sandbox.*` methods.
 *
 * Cross-surface parity gap closure: `wotann sandbox list` and
 * `wotann sandbox exec` lived in the CLI only, so Desktop and iOS
 * could not drive sandbox execution through the daemon. This module
 * promotes the same logic to JSON-RPC handlers so any surface that
 * speaks kairos-rpc can list backends and run sandboxed commands.
 *
 * Methods:
 *   - `sandbox.list({})` — Enumerate every WOTANN-known backend +
 *     availability. Mirrors `wotann sandbox list`.
 *   - `sandbox.exec({ command, backend?, workingDir?, timeoutMs? })` —
 *     Run a command through a `CompositeBackend` fallback chain.
 *     `backend` accepts a single name ("docker") or a comma-separated
 *     priority chain ("docker,flyio,local"). Default chain is
 *     "docker,local" — most-isolated first, local fallback (no
 *     vendor bias per QB #1).
 *
 * Quality bars honored:
 *   - QB #6 (honest fallback): unknown backend names error with the
 *     valid set rather than silently dropping.
 *   - QB #7 (per-call state): a fresh `CompositeBackend` is built per
 *     `sandbox.exec` call — no module-global cache.
 *   - QB #14 (real-code-path test): tests cover both methods end-to-end
 *     by registering a temp Map and calling them.
 */

import {
  listAvailableBackends,
  type BackendListing,
} from "../../sandbox/execution-environments.js";
import { createBackendChain, type BackendType } from "../../sandbox/terminal-backends.js";

// ── Types ────────────────────────────────────────────────

export type Handler = (params: Record<string, unknown>) => Promise<unknown>;

const VALID_BACKEND_TYPES: ReadonlySet<string> = new Set([
  "local",
  "docker",
  "ssh",
  "daytona",
  "modal",
  "flyio",
]);

const DEFAULT_CHAIN: readonly BackendType[] = ["docker", "local"];

// ── Public types for the RPC envelope ────────────────────

export interface SandboxListResult {
  readonly backends: readonly BackendListing[];
}

export interface SandboxExecParams {
  readonly command: string;
  readonly backend?: string;
  readonly workingDir?: string;
  readonly timeoutMs?: number;
}

export interface SandboxExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly routedTo: string | null;
  readonly chain: readonly string[];
}

// ── Helpers ──────────────────────────────────────────────

function parseChain(raw: string | undefined): {
  readonly chain: readonly BackendType[];
  readonly invalid: readonly string[];
} {
  const text = (raw ?? "").trim();
  if (text.length === 0) {
    return { chain: DEFAULT_CHAIN, invalid: [] };
  }
  const parts = text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const invalid = parts.filter((t) => !VALID_BACKEND_TYPES.has(t));
  if (invalid.length > 0) {
    return { chain: [], invalid };
  }
  return { chain: parts as readonly BackendType[], invalid: [] };
}

function asString(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

function asPositiveNumber(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : undefined;
}

// ── Handlers ─────────────────────────────────────────────

const handleSandboxList: Handler = async () => {
  const backends = listAvailableBackends();
  const result: SandboxListResult = { backends };
  return result;
};

const handleSandboxExec: Handler = async (params) => {
  const command = asString(params["command"]);
  if (!command) {
    throw Object.assign(new Error("sandbox.exec: 'command' is required"), {
      code: -32602,
    });
  }

  const { chain, invalid } = parseChain(asString(params["backend"]));
  if (invalid.length > 0) {
    throw Object.assign(
      new Error(
        `sandbox.exec: unknown backend(s): ${invalid.join(", ")}. ` +
          `Valid: ${[...VALID_BACKEND_TYPES].join(", ")}`,
      ),
      { code: -32602 },
    );
  }

  const composite = createBackendChain(chain, {});
  await composite.connect();

  const runOpts: { cwd?: string; timeoutMs?: number } = {};
  const cwd = asString(params["workingDir"]);
  if (cwd) runOpts.cwd = cwd;
  const timeoutMs = asPositiveNumber(params["timeoutMs"]);
  if (timeoutMs !== undefined) runOpts.timeoutMs = timeoutMs;

  const result = await composite.execute(command, runOpts);
  const envelope: SandboxExecResult = {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    routedTo: composite.currentChildName(),
    chain: chain as readonly string[],
  };
  return envelope;
};

// ── Registration ─────────────────────────────────────────

/**
 * Register the `sandbox.*` handlers on a handler map. Idempotent:
 * later registrations overwrite earlier ones for the same method.
 *
 * Called from `kairos-rpc.ts` via a single import line so the daemon's
 * method registry exposes `sandbox.list` and `sandbox.exec` to every
 * surface that speaks RPC (Desktop, iOS, MCP).
 */
export function registerSandboxHandlers(handlers: Map<string, Handler>): void {
  handlers.set("sandbox.list", handleSandboxList);
  handlers.set("sandbox.exec", handleSandboxExec);
}

// ── Test-only handle exports ─────────────────────────────

export const _testOnly = {
  handleSandboxList,
  handleSandboxExec,
  parseChain,
  VALID_BACKEND_TYPES,
} as const;

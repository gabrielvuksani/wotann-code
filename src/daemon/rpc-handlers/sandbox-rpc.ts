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
import { DockerSandbox, type SandboxConfig, type VolumeMount } from "../../sandbox/docker-backend.js";
import { SandboxSessionLifecycle } from "../../sandbox/session-lifecycle.js";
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

export interface SandboxSessionExecParams {
  readonly sessionId: string;
  readonly command: string;
  readonly image?: string;
  readonly workingDir?: string;
  readonly timeoutMs?: number;
  readonly networkPolicy?: "none" | "restricted" | "full";
  readonly memoryMb?: number;
  readonly cpuLimit?: number;
  readonly volumes?: readonly VolumeMount[];
}

export interface SandboxSessionExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly oomKilled: boolean;
  readonly sessionId: string;
  readonly containerId: string;
  readonly configHash: string;
  readonly recreated: boolean;
}

export interface RegisterSandboxHandlersOptions {
  readonly lifecycle?: SandboxSessionLifecycle;
  readonly authorizeAction?: (action: {
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly cwd: string;
  }) => Promise<{ readonly ok: boolean; readonly error?: string }>;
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

function asNetworkPolicy(x: unknown): SandboxConfig["networkPolicy"] | undefined {
  return x === "none" || x === "restricted" || x === "full" ? x : undefined;
}

function asVolumes(x: unknown): readonly VolumeMount[] {
  if (x === undefined) return [];
  if (!Array.isArray(x)) {
    throw Object.assign(new Error("sandbox.session.exec: 'volumes' must be an array"), {
      code: -32602,
    });
  }
  return x.map((item, index) => {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof (item as { hostPath?: unknown }).hostPath !== "string" ||
      typeof (item as { containerPath?: unknown }).containerPath !== "string" ||
      typeof (item as { readOnly?: unknown }).readOnly !== "boolean"
    ) {
      throw Object.assign(
        new Error(
          `sandbox.session.exec: volumes[${index}] must include hostPath, containerPath, readOnly`,
        ),
        { code: -32602 },
      );
    }
    const volume = item as VolumeMount;
    return {
      hostPath: volume.hostPath,
      containerPath: volume.containerPath,
      readOnly: volume.readOnly,
    };
  });
}

function buildSessionConfig(params: Record<string, unknown>): SandboxConfig {
  return {
    tier: "docker",
    image: asString(params["image"]) ?? "node:20-slim",
    memoryMb: asPositiveNumber(params["memoryMb"]) ?? 512,
    cpuLimit: asPositiveNumber(params["cpuLimit"]) ?? 1,
    timeoutMs: asPositiveNumber(params["timeoutMs"]) ?? 30_000,
    networkPolicy: asNetworkPolicy(params["networkPolicy"]) ?? "none",
    volumes: asVolumes(params["volumes"]),
  };
}

async function authorizeSandboxExecution(
  options: RegisterSandboxHandlersOptions,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  cwd: string,
): Promise<void> {
  if (!options.authorizeAction) {
    throw new Error(`${tool}: runtime taint substrate is unavailable`);
  }
  const result = await options.authorizeAction({ tool, args, cwd });
  if (!result.ok) {
    throw new Error(`${tool} denied by taint policy: ${result.error ?? "denied"}`);
  }
}

// ── Handlers ─────────────────────────────────────────────

const handleSandboxList: Handler = async () => {
  const backends = listAvailableBackends();
  const result: SandboxListResult = { backends };
  return result;
};

function makeSandboxExec(options: RegisterSandboxHandlersOptions): Handler {
  return async (params) => {
    const command = asString(params["command"]);
    if (!command) {
      throw Object.assign(new Error("sandbox.exec: 'command' is required"), {
        code: -32602,
      });
    }

    const backend = asString(params["backend"]);
    const { chain, invalid } = parseChain(backend);
    if (invalid.length > 0) {
      throw Object.assign(
        new Error(
          `sandbox.exec: unknown backend(s): ${invalid.join(", ")}. ` +
            `Valid: ${[...VALID_BACKEND_TYPES].join(", ")}`,
        ),
        { code: -32602 },
      );
    }

    const runOpts: { cwd?: string; timeoutMs?: number } = {};
    const cwd = asString(params["workingDir"]);
    if (cwd) runOpts.cwd = cwd;
    const timeoutMs = asPositiveNumber(params["timeoutMs"]);
    if (timeoutMs !== undefined) runOpts.timeoutMs = timeoutMs;
    await authorizeSandboxExecution(
      options,
      "sandbox.exec",
      {
        command,
        ...(backend !== undefined ? { backend } : {}),
        ...(cwd !== undefined ? { workingDir: cwd } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      },
      cwd ?? process.cwd(),
    );

    const composite = createBackendChain(chain, {});
    await composite.connect();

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
}

function makeSandboxSessionExec(
  lifecycle: SandboxSessionLifecycle,
  options: RegisterSandboxHandlersOptions,
): Handler {
  return async (params) => {
    const sessionId = asString(params["sessionId"]);
    if (!sessionId) {
      throw Object.assign(new Error("sandbox.session.exec: 'sessionId' is required"), {
        code: -32602,
      });
    }
    const command = asString(params["command"]);
    if (!command) {
      throw Object.assign(new Error("sandbox.session.exec: 'command' is required"), {
        code: -32602,
      });
    }
    const config = buildSessionConfig(params);
    const cwd = asString(params["workingDir"]);
    await authorizeSandboxExecution(
      options,
      "sandbox.session.exec",
      {
        sessionId,
        command,
        config,
        ...(cwd !== undefined ? { workingDir: cwd } : {}),
      },
      cwd ?? process.cwd(),
    );
    const run = await lifecycle.execute(
      sessionId,
      config,
      command,
      cwd,
    );
    const envelope: SandboxSessionExecResult = {
      stdout: run.result.stdout,
      stderr: run.result.stderr,
      exitCode: run.result.exitCode,
      durationMs: run.result.durationMs,
      oomKilled: run.result.oomKilled,
      sessionId: run.session.sessionId,
      containerId: run.session.containerId,
      configHash: run.session.configHash,
      recreated: run.recreated,
    };
    return envelope;
  };
}

function makeSandboxSessionList(lifecycle: SandboxSessionLifecycle): Handler {
  return async () => ({ sessions: lifecycle.list() });
}

function makeSandboxSessionDestroy(
  lifecycle: SandboxSessionLifecycle,
  options: RegisterSandboxHandlersOptions,
): Handler {
  return async (params) => {
    const sessionId = asString(params["sessionId"]);
    if (!sessionId) {
      throw Object.assign(new Error("sandbox.session.destroy: 'sessionId' is required"), {
        code: -32602,
      });
    }
    await authorizeSandboxExecution(
      options,
      "sandbox.session.destroy",
      { sessionId },
      process.cwd(),
    );
    return { destroyed: await lifecycle.destroy(sessionId) };
  };
}

// ── Registration ─────────────────────────────────────────

/**
 * Register the `sandbox.*` handlers on a handler map. Idempotent:
 * later registrations overwrite earlier ones for the same method.
 *
 * Called from `kairos-rpc.ts` via a single import line so the daemon's
 * method registry exposes `sandbox.list` and `sandbox.exec` to every
 * surface that speaks RPC (Desktop, iOS, MCP).
 */
export function registerSandboxHandlers(
  handlers: Map<string, Handler>,
  options: RegisterSandboxHandlersOptions = {},
): void {
  const lifecycle =
    options.lifecycle ?? new SandboxSessionLifecycle({ provider: new DockerSandbox() });
  handlers.set("sandbox.list", handleSandboxList);
  handlers.set("sandbox.exec", makeSandboxExec(options));
  handlers.set("sandbox.session.exec", makeSandboxSessionExec(lifecycle, options));
  handlers.set("sandbox.session.list", makeSandboxSessionList(lifecycle));
  handlers.set("sandbox.session.destroy", makeSandboxSessionDestroy(lifecycle, options));
}

// ── Test-only handle exports ─────────────────────────────

export const _testOnly = {
  handleSandboxList,
  makeSandboxExec,
  makeSandboxSessionExec,
  makeSandboxSessionList,
  makeSandboxSessionDestroy,
  buildSessionConfig,
  parseChain,
  VALID_BACKEND_TYPES,
} as const;

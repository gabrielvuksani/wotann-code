/**
 * VM-per-session sandbox — Docker-backed isolation modeled on
 * coasty-ai/open-computer-use. Every session gets its own container
 * with a forwarded display so the agent can't escape into the host.
 *
 * Honest stub: when Docker isn't on PATH (or `docker version` fails),
 * `createVmSession` resolves to `{ ok: false, error: "docker:unavailable" }`
 * instead of silently shelling out. We never silently succeed; tests
 * pass on CI without Docker installed.
 *
 * QUALITY BARS
 *   - QB#1 immutable value types: every public shape is `readonly`
 *   - QB#6 honest stub: missing Docker → explicit failure result
 *   - QB#7 per-call state: caller passes a `runner` per call. The
 *     module exposes a default factory (`createVmIsolation()`) that
 *     binds Node's child_process via `execFileNoThrow` once. No
 *     parallel construction issues — sessions live inside the
 *     instance.
 *   - QB#13 env guard: zero `process.env` reads
 *   - QB#19 zombie-instance check: the `VmIsolation` returned has all
 *     four methods wired (createVmSession, executeAction, destroySession,
 *     listSessions); not just constructed and forgotten.
 *
 * SECURITY: every Docker invocation goes through the injected runner,
 * which uses execFileNoThrow under the hood (argv-only, no shell
 * interpolation). Image names are validated against a strict regex.
 */

import type { BrowserAction, BrowserActionResult } from "../browser/atomic-actions.js";

// ── Public types ─────────────────────────────────────────────────────────

export interface VmSessionDescriptor {
  readonly sessionId: string;
  readonly containerId: string;
  readonly image: string;
  readonly displayPort: number;
  readonly createdAt: number;
}

export interface VmCreateOptions {
  readonly image: string;
  readonly displayPort?: number;
}

export interface VmCreateOk {
  readonly ok: true;
  readonly session: VmSessionDescriptor;
}

export interface VmFailure {
  readonly ok: false;
  readonly error: string;
}

export type VmCreateResult = VmCreateOk | VmFailure;

export interface VmExecuteOk {
  readonly ok: true;
  readonly result: BrowserActionResult;
}
export type VmExecuteResult = VmExecuteOk | VmFailure;

export interface VmDestroyOk {
  readonly ok: true;
  readonly sessionId: string;
}
export type VmDestroyResult = VmDestroyOk | VmFailure;

export interface VmIsolation {
  readonly createVmSession: (opts: VmCreateOptions) => Promise<VmCreateResult>;
  readonly executeAction: (sessionId: string, action: BrowserAction) => Promise<VmExecuteResult>;
  readonly destroySession: (sessionId: string) => Promise<VmDestroyResult>;
  readonly listSessions: () => readonly VmSessionDescriptor[];
}

/**
 * Structural runner interface. Production wires this to
 * `execFileNoThrow("docker", [...])`; tests inject an in-memory stub
 * that records commands and returns canned results.
 */
export interface VmRunner {
  readonly probe: () => Promise<{ ok: boolean; reason?: string }>;
  readonly run: (
    args: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  readonly now: () => number;
  readonly newId: () => string;
}

// ── Validation ──────────────────────────────────────────────────────────

const IMAGE_RE = /^[a-z0-9][a-z0-9._\-/:]{0,127}$/i;

function validateImage(image: string): string | null {
  if (!image || image.trim() === "") return "image:empty";
  if (!IMAGE_RE.test(image)) return "image:invalid-format";
  return null;
}

// ── Implementation ───────────────────────────────────────────────────────

interface InternalSession {
  readonly desc: VmSessionDescriptor;
}

export function createVmIsolation(runner: VmRunner): VmIsolation {
  // Mutable map kept INSIDE this closure — service-style encapsulation.
  // Public surface still returns immutable snapshots.
  const sessions = new Map<string, InternalSession>();

  const failure = (error: string): VmFailure => ({ ok: false, error });

  const createVmSession = async (opts: VmCreateOptions): Promise<VmCreateResult> => {
    const imgErr = validateImage(opts.image);
    if (imgErr) return failure(imgErr);

    const probe = await runner.probe();
    if (!probe.ok) return failure(`docker:unavailable${probe.reason ? `:${probe.reason}` : ""}`);

    const displayPort = opts.displayPort ?? 5900;
    if (!Number.isInteger(displayPort) || displayPort < 1 || displayPort > 65535) {
      return failure("invalid-display-port");
    }

    const sessionId = runner.newId();
    const args = [
      "run",
      "--rm",
      "--detach",
      "--name",
      `wotann-${sessionId}`,
      "--publish",
      `${displayPort}:5900`,
      opts.image,
    ];
    const r = await runner.run(args);
    if (r.exitCode !== 0) {
      return failure(`docker:run-failed:exit=${r.exitCode}:${r.stderr.trim().slice(0, 240)}`);
    }
    const containerId = r.stdout.trim();
    if (containerId === "") return failure("docker:run:empty-stdout");

    const desc: VmSessionDescriptor = {
      sessionId,
      containerId,
      image: opts.image,
      displayPort,
      createdAt: runner.now(),
    };
    sessions.set(sessionId, { desc });
    return { ok: true, session: desc };
  };

  const executeAction = async (
    sessionId: string,
    action: BrowserAction,
  ): Promise<VmExecuteResult> => {
    const s = sessions.get(sessionId);
    if (!s) return failure(`session:not-found:${sessionId}`);

    // Forward the action as a JSON-encoded blob to the in-container
    // executor. Production deployments mount a small agent that reads
    // these and reports back; the honest stub here returns a structured
    // error so callers never get false success.
    const args = ["exec", s.desc.containerId, "wotann-vm-exec", JSON.stringify(action)];
    const r = await runner.run(args);
    if (r.exitCode !== 0) {
      return {
        ok: true,
        result: { ok: false, error: `vm-exec:exit=${r.exitCode}:${r.stderr.trim().slice(0, 240)}` },
      };
    }
    const out = r.stdout.trim();
    return { ok: true, result: { ok: true, text: out } };
  };

  const destroySession = async (sessionId: string): Promise<VmDestroyResult> => {
    const s = sessions.get(sessionId);
    if (!s) return failure(`session:not-found:${sessionId}`);
    const r = await runner.run(["rm", "--force", s.desc.containerId]);
    sessions.delete(sessionId);
    if (r.exitCode !== 0) {
      return failure(`docker:rm-failed:exit=${r.exitCode}:${r.stderr.trim().slice(0, 240)}`);
    }
    return { ok: true, sessionId };
  };

  const listSessions = (): readonly VmSessionDescriptor[] =>
    Object.freeze(Array.from(sessions.values()).map((s) => s.desc));

  return Object.freeze({ createVmSession, executeAction, destroySession, listSessions });
}

/**
 * Default runner backed by `docker` on PATH. Honest stub: probes via
 * `docker version` and reports the failure explicitly when Docker is
 * absent.
 */
export async function buildDefaultVmRunner(): Promise<VmRunner> {
  const { execFileNoThrow } = await import("../utils/execFileNoThrow.js");
  const { randomUUID } = await import("node:crypto");

  const runner: VmRunner = {
    probe: async () => {
      try {
        const r = await execFileNoThrow("docker", ["version", "--format", "{{.Server.Version}}"]);
        if (r.exitCode !== 0) return { ok: false, reason: `exit=${r.exitCode}` };
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
    },
    run: async (args) => execFileNoThrow("docker", args),
    now: () => Date.now(),
    newId: () => randomUUID(),
  };
  return runner;
}

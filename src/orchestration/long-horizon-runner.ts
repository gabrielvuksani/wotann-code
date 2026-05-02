/**
 * Long-Horizon Runner — deer-flow-style multi-hour parallel orchestrator.
 *
 * Inspired by https://github.com/bytedance/deer-flow which drives long-running
 * (hours-scale) tasks via parallel sub-agents with checkpoints between phases.
 *
 * This module is a NEW addition that does NOT touch the existing
 * `long-horizon-orchestrator.ts` (autonovel-style phase-gated runner).
 * Both can coexist — autonovel's runner is single-track + dual-persona-review;
 * deer-flow's pattern is wide parallel fan-out per phase.
 *
 * Design:
 *   - A run is a sequence of phases. Each phase has N sub-agents that fan out
 *     in parallel; the phase completes when all sub-agents return (or fail).
 *   - After every phase, we atomically checkpoint state to
 *     `~/.wotann/long-horizon-checkpoints/<runId>.json` so that a crash / pause
 *     can be resumed from the last completed phase.
 *   - Caller injects `subAgent` — the function that actually does work for
 *     one sub-agent. We never make LLM calls directly. If `subAgent` is not
 *     supplied, we use a deterministic test-fixture worker that echoes its
 *     own input so the runner is testable without network.
 *
 * Quality bars:
 *   - QB #6  honest stubs: missing subAgent → echo-fixture, NEVER silent success
 *   - QB #7  per-call state: state lives on a `LongHorizonRun` instance, not in
 *     module globals. Each `startRun` returns its own controller.
 *   - QB #13 env guard: env reads only via `resolveWotannHome()`.
 *   - QB #14 verification: tests assert checkpoint files exist + match shape.
 */

import { join } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { atomicWriteJson } from "../utils/atomic-write.js";
import { resolveWotannHome } from "../utils/wotann-home.js";

// ── Public types ────────────────────────────────────────────

export interface LongHorizonPhase {
  readonly name: string;
  readonly subAgentCount: number;
  readonly subAgentInputs: readonly string[];
}

export interface LongHorizonInput {
  readonly runId: string;
  readonly phases: readonly LongHorizonPhase[];
  readonly subAgent?: SubAgentFn;
}

export type SubAgentFn = (input: SubAgentInput) => Promise<SubAgentResult>;

export interface SubAgentInput {
  readonly phaseName: string;
  readonly subAgentIndex: number;
  readonly prompt: string;
}

export interface SubAgentResult {
  readonly ok: boolean;
  readonly output: string;
  readonly error?: string;
}

export interface PhaseResult {
  readonly phaseName: string;
  readonly subAgentResults: readonly SubAgentResult[];
  readonly startedAt: number;
  readonly completedAt: number;
}

export type RunStatus = "running" | "paused" | "cancelled" | "completed" | "failed";

export interface RunCheckpoint {
  readonly runId: string;
  readonly status: RunStatus;
  readonly currentPhaseIndex: number;
  readonly completedPhases: readonly PhaseResult[];
  readonly updatedAt: number;
}

export interface LongHorizonController {
  readonly runId: string;
  readonly result: Promise<RunCheckpoint>;
  pause(): void;
  resume(): void;
  cancel(): void;
  status(): RunStatus;
}

// ── Public API ──────────────────────────────────────────────

/** Returns the on-disk checkpoint path for a runId. Pure. */
export function checkpointPath(runId: string): string {
  return join(resolveWotannHome(), "long-horizon-checkpoints", `${runId}.json`);
}

/** Read a checkpoint from disk. {ok:false} when missing or malformed. */
export async function loadCheckpoint(
  runId: string,
): Promise<{ ok: true; checkpoint: RunCheckpoint } | { ok: false; error: string }> {
  const path = checkpointPath(runId);
  if (!existsSync(path)) {
    return { ok: false, error: `long-horizon-runner: no checkpoint for runId "${runId}"` };
  }
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text) as RunCheckpoint;
    return { ok: true, checkpoint: parsed };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `long-horizon-runner: failed to read checkpoint — ${reason}` };
  }
}

/**
 * Start a long-horizon run. Returns a controller that exposes pause/resume/cancel
 * and a `result` promise that resolves to the final checkpoint.
 */
export function startRun(input: LongHorizonInput): LongHorizonController {
  if (typeof input.runId !== "string" || input.runId.length === 0) {
    throw new Error("long-horizon-runner: runId required");
  }
  if (!Array.isArray(input.phases) || input.phases.length === 0) {
    throw new Error("long-horizon-runner: at least one phase required");
  }
  const subAgent: SubAgentFn = input.subAgent ?? echoFixtureSubAgent;
  const state = {
    status: "running" as RunStatus,
    currentPhaseIndex: 0,
    completedPhases: [] as PhaseResult[],
  };

  const pauseGate = createPauseGate();
  const result = drive(input, subAgent, state, pauseGate);

  return {
    runId: input.runId,
    result,
    pause: () => {
      if (state.status === "running") {
        state.status = "paused";
        pauseGate.pause();
      }
    },
    resume: () => {
      if (state.status === "paused") {
        state.status = "running";
        pauseGate.resume();
      }
    },
    cancel: () => {
      if (state.status === "running" || state.status === "paused") {
        state.status = "cancelled";
        pauseGate.resume(); // unblock so the loop can observe cancellation
      }
    },
    status: () => state.status,
  };
}

// ── Internals ───────────────────────────────────────────────

interface DriveState {
  status: RunStatus;
  currentPhaseIndex: number;
  completedPhases: PhaseResult[];
}

async function drive(
  input: LongHorizonInput,
  subAgent: SubAgentFn,
  state: DriveState,
  pauseGate: PauseGate,
): Promise<RunCheckpoint> {
  const ckptDir = join(resolveWotannHome(), "long-horizon-checkpoints");
  if (!existsSync(ckptDir)) {
    await mkdir(ckptDir, { recursive: true });
  }
  for (let i = 0; i < input.phases.length; i += 1) {
    state.currentPhaseIndex = i;
    await pauseGate.waitIfPaused();
    if (state.status === "cancelled") break;

    const phase = input.phases[i];
    if (!phase) continue;
    const startedAt = Date.now();
    const subAgentInputs =
      phase.subAgentInputs.length > 0
        ? phase.subAgentInputs
        : new Array<string>(phase.subAgentCount).fill("");
    const fanOut = subAgentInputs.map((prompt, idx) =>
      runSubAgentSafe(subAgent, { phaseName: phase.name, subAgentIndex: idx, prompt }),
    );
    const subAgentResults = await Promise.all(fanOut);
    const completedAt = Date.now();
    const phaseResult: PhaseResult = {
      phaseName: phase.name,
      subAgentResults,
      startedAt,
      completedAt,
    };
    state.completedPhases.push(phaseResult);
    const allOk = subAgentResults.every((r) => r.ok);
    if (!allOk) {
      state.status = "failed";
      await persistCheckpoint(input.runId, state);
      return snapshot(input.runId, state);
    }
    await persistCheckpoint(input.runId, state);
  }
  if (state.status !== "cancelled") state.status = "completed";
  await persistCheckpoint(input.runId, state);
  return snapshot(input.runId, state);
}

async function runSubAgentSafe(fn: SubAgentFn, input: SubAgentInput): Promise<SubAgentResult> {
  try {
    return await fn(input);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, output: "", error: reason };
  }
}

async function persistCheckpoint(runId: string, state: DriveState): Promise<void> {
  const ckpt = snapshot(runId, state);
  await atomicWriteJson(checkpointPath(runId), ckpt);
}

function snapshot(runId: string, state: DriveState): RunCheckpoint {
  return {
    runId,
    status: state.status,
    currentPhaseIndex: state.currentPhaseIndex,
    completedPhases: state.completedPhases.map((p) => ({ ...p })),
    updatedAt: Date.now(),
  };
}

// ── Pause gate ──────────────────────────────────────────────

interface PauseGate {
  pause(): void;
  resume(): void;
  waitIfPaused(): Promise<void>;
}

function createPauseGate(): PauseGate {
  let paused = false;
  let resolver: (() => void) | null = null;
  let waiter: Promise<void> | null = null;
  return {
    pause: () => {
      if (paused) return;
      paused = true;
      waiter = new Promise<void>((r) => {
        resolver = r;
      });
    },
    resume: () => {
      if (!paused) return;
      paused = false;
      if (resolver) {
        const r = resolver;
        resolver = null;
        waiter = null;
        r();
      }
    },
    waitIfPaused: async () => {
      if (paused && waiter) await waiter;
    },
  };
}

// ── Honest test fixture ─────────────────────────────────────

async function echoFixtureSubAgent(input: SubAgentInput): Promise<SubAgentResult> {
  return {
    ok: true,
    output: `[echo-fixture] phase=${input.phaseName} idx=${input.subAgentIndex} prompt=${input.prompt}`,
  };
}

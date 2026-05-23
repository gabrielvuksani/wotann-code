import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

export type TaskflowStep =
  | {
      readonly id: string;
      readonly type: "task";
      readonly task: string;
      readonly input?: unknown;
    }
  | {
      readonly id: string;
      readonly type: "wait";
      readonly until: number;
    }
  | {
      readonly id: string;
      readonly type: "child";
      readonly flow: TaskflowDefinition;
      readonly input?: unknown;
    };

export interface TaskflowDefinition {
  readonly id: string;
  readonly steps: readonly TaskflowStep[];
}

export type TaskflowRunStatus = "pending" | "running" | "waiting" | "completed" | "failed";

export interface TaskflowStepState {
  readonly id: string;
  readonly type: TaskflowStep["type"];
  readonly status: TaskflowRunStatus | "skipped";
  readonly output?: unknown;
  readonly error?: string;
  readonly childRunId?: string;
}

export interface TaskflowRunState {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly flowId: string;
  readonly status: TaskflowRunStatus;
  readonly cursor: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly waitingUntil?: number;
  readonly steps: readonly TaskflowStepState[];
  readonly output?: unknown;
  readonly error?: string;
}

export interface TaskflowExecutorContext {
  readonly runId: string;
  readonly stepId: string;
  readonly previousOutput: unknown;
}

export type TaskflowTaskExecutor = (
  task: string,
  input: unknown,
  context: TaskflowExecutorContext,
) => Promise<unknown>;

export interface TaskflowRunOptions {
  readonly runId: string;
  readonly storageRoot?: string;
  readonly now?: number;
  readonly executor: TaskflowTaskExecutor;
}

export interface TaskflowRunResult {
  readonly state: TaskflowRunState;
  readonly waiting: boolean;
}

export async function runTaskflow(
  definition: TaskflowDefinition,
  initialInput: unknown,
  options: TaskflowRunOptions,
): Promise<TaskflowRunResult> {
  validateDefinition(definition);
  const now = options.now ?? Date.now();
  const dir = taskflowRunDir(options.runId, options.storageRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const previous = loadTaskflowState(options.runId, options.storageRoot);
  let state =
    previous ??
    createInitialState({
      runId: options.runId,
      flowId: definition.id,
      steps: definition.steps,
      now,
    });
  let previousOutput = state.cursor === 0 ? initialInput : state.output;

  if (state.status === "completed" || state.status === "failed") {
    return { state, waiting: false };
  }
  if (state.status === "waiting" && state.waitingUntil !== undefined && state.waitingUntil > now) {
    return { state, waiting: true };
  }

  state = { ...state, status: "running", waitingUntil: undefined, updatedAt: now };
  persistTaskflowState(state, options.storageRoot);

  for (let index = state.cursor; index < definition.steps.length; index++) {
    const step = definition.steps[index]!;
    const started = markStep(state, step.id, "running", now);
    state = { ...started, cursor: index, status: "running", updatedAt: now };
    persistTaskflowState(state, options.storageRoot);

    try {
      if (step.type === "wait") {
        if (step.until > now) {
          state = {
            ...markStep(state, step.id, "waiting", now),
            status: "waiting",
            waitingUntil: step.until,
            cursor: index,
            updatedAt: now,
          };
          persistTaskflowState(state, options.storageRoot);
          return { state, waiting: true };
        }
        previousOutput = { waitedUntil: step.until };
      } else if (step.type === "child") {
        const childRunId = `${options.runId}.${step.id}`;
        const child = await runTaskflow(step.flow, step.input ?? previousOutput, {
          ...options,
          runId: childRunId,
        });
        if (child.waiting) {
          state = {
            ...markStep(state, step.id, "waiting", now, undefined, undefined, childRunId),
            status: "waiting",
            cursor: index,
            waitingUntil: child.state.waitingUntil,
            updatedAt: now,
          };
          persistTaskflowState(state, options.storageRoot);
          return { state, waiting: true };
        }
        if (child.state.status === "failed") {
          throw new Error(child.state.error ?? `child flow failed: ${childRunId}`);
        }
        previousOutput = child.state.output;
        state = markStep(state, step.id, "completed", now, previousOutput, undefined, childRunId);
      } else {
        previousOutput = await options.executor(step.task, step.input ?? previousOutput, {
          runId: options.runId,
          stepId: step.id,
          previousOutput,
        });
      }

      state = {
        ...markStep(state, step.id, "completed", now, previousOutput),
        cursor: index + 1,
        output: previousOutput,
        updatedAt: now,
      };
      persistTaskflowState(state, options.storageRoot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state = {
        ...markStep(state, step.id, "failed", now, undefined, message),
        status: "failed",
        error: message,
        updatedAt: now,
      };
      persistTaskflowState(state, options.storageRoot);
      return { state, waiting: false };
    }
  }

  state = {
    ...state,
    status: "completed",
    cursor: definition.steps.length,
    output: previousOutput,
    updatedAt: now,
  };
  persistTaskflowState(state, options.storageRoot);
  return { state, waiting: false };
}

export function loadTaskflowState(runId: string, storageRoot?: string): TaskflowRunState | null {
  const path = taskflowStatePath(runId, storageRoot);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as TaskflowRunState;
}

export function taskflowRunDir(runId: string, storageRoot?: string): string {
  return join(storageRoot ?? resolveWotannHomeSubdir("taskflows"), safeRunId(runId));
}

function taskflowStatePath(runId: string, storageRoot?: string): string {
  return join(taskflowRunDir(runId, storageRoot), "state.json");
}

function persistTaskflowState(state: TaskflowRunState, storageRoot?: string): void {
  const dir = taskflowRunDir(state.runId, storageRoot);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileAtomic(taskflowStatePath(state.runId, storageRoot), JSON.stringify(state, null, 2));
}

function createInitialState(input: {
  readonly runId: string;
  readonly flowId: string;
  readonly steps: readonly TaskflowStep[];
  readonly now: number;
}): TaskflowRunState {
  return {
    schemaVersion: 1,
    runId: input.runId,
    flowId: input.flowId,
    status: "pending",
    cursor: 0,
    createdAt: input.now,
    updatedAt: input.now,
    steps: input.steps.map((step) => ({
      id: step.id,
      type: step.type,
      status: "pending",
    })),
  };
}

function markStep(
  state: TaskflowRunState,
  stepId: string,
  status: TaskflowStepState["status"],
  now: number,
  output?: unknown,
  error?: string,
  childRunId?: string,
): TaskflowRunState {
  return {
    ...state,
    updatedAt: now,
    steps: state.steps.map((step) =>
      step.id === stepId
        ? {
            ...step,
            status,
            ...(output !== undefined ? { output } : {}),
            ...(error !== undefined ? { error } : {}),
            ...(childRunId !== undefined ? { childRunId } : {}),
          }
        : step,
    ),
  };
}

function validateDefinition(definition: TaskflowDefinition): void {
  if (!definition.id) throw new Error("taskflow id is required");
  const seen = new Set<string>();
  for (const step of definition.steps) {
    if (!step.id) throw new Error("taskflow step id is required");
    if (seen.has(step.id)) throw new Error(`duplicate taskflow step id: ${step.id}`);
    seen.add(step.id);
    if (step.type === "task" && !step.task) throw new Error(`task step ${step.id} missing task`);
  }
}

function safeRunId(runId: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(runId)) {
    throw new Error("taskflow runId may only contain letters, numbers, dot, underscore, and dash");
  }
  return runId;
}

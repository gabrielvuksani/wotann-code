export const CURRENT_RUN_STATE_SCHEMA_VERSION = 2 as const;

export const RUN_STATE_SCHEMA_VERSION_SUMMARIES = {
  1: "Initial durable run state: run id, status, steps, timestamps, optional interrupt.",
  2: "Adds per-step attempt count and explicit resume cursor for interrupted runs.",
} as const;

export type RunStateStatus = "pending" | "running" | "interrupted" | "completed" | "failed";
export type RunStepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface RunStateStep {
  readonly id: string;
  readonly status: RunStepStatus;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly error?: string;
  readonly attempts: number;
}

export interface RunInterrupt {
  readonly reason: string;
  readonly atStepId: string;
  readonly resumable: boolean;
  readonly payload?: unknown;
}

export interface RunState {
  readonly schemaVersion: typeof CURRENT_RUN_STATE_SCHEMA_VERSION;
  readonly runId: string;
  readonly status: RunStateStatus;
  readonly steps: readonly RunStateStep[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly resumeCursor?: string;
  readonly interrupt?: RunInterrupt;
}

type LegacyRunStateV1 = Omit<RunState, "schemaVersion" | "steps" | "resumeCursor"> & {
  readonly schemaVersion?: 1;
  readonly version?: 1;
  readonly steps: ReadonlyArray<Omit<RunStateStep, "attempts"> & { readonly attempts?: number }>;
};

export function createRunState(input: {
  readonly runId: string;
  readonly steps: readonly Omit<RunStateStep, "attempts" | "status">[];
  readonly now?: number;
}): RunState {
  const now = input.now ?? Date.now();
  return {
    schemaVersion: CURRENT_RUN_STATE_SCHEMA_VERSION,
    runId: requireNonEmpty(input.runId, "runId"),
    status: "pending",
    steps: input.steps.map((step) => ({
      ...step,
      id: requireNonEmpty(step.id, "step.id"),
      status: "pending",
      attempts: 0,
    })),
    createdAt: now,
    updatedAt: now,
  };
}

export function interruptRunState(
  state: RunState,
  interrupt: RunInterrupt,
  now: number = Date.now(),
): RunState {
  return {
    ...state,
    status: "interrupted",
    interrupt: {
      ...interrupt,
      reason: requireNonEmpty(interrupt.reason, "interrupt.reason"),
      atStepId: requireNonEmpty(interrupt.atStepId, "interrupt.atStepId"),
    },
    resumeCursor: interrupt.resumable ? interrupt.atStepId : state.resumeCursor,
    updatedAt: now,
  };
}

export function resumeRunState(state: RunState, now: number = Date.now()): RunState {
  if (state.status !== "interrupted" || !state.interrupt) {
    throw new Error(`RunState ${state.runId} is not interrupted`);
  }
  if (!state.interrupt.resumable) {
    throw new Error(`RunState ${state.runId} interrupt is not resumable: ${state.interrupt.reason}`);
  }
  return {
    ...state,
    status: "running",
    resumeCursor: state.interrupt.atStepId,
    interrupt: undefined,
    updatedAt: now,
  };
}

export function serializeRunState(state: RunState): string {
  validateRunState(state);
  return JSON.stringify(sortObjectKeys(state), null, 2);
}

export function deserializeRunState(serialized: string): RunState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (error) {
    throw new Error(
      `Invalid RunState JSON: ${error instanceof Error ? error.message : "unknown parse error"}`,
    );
  }
  return migrateRunState(parsed);
}

export function migrateRunState(input: unknown): RunState {
  if (!isRecord(input)) throw new Error("RunState must be an object");
  const version = input["schemaVersion"] ?? input["version"] ?? 1;
  if (version === CURRENT_RUN_STATE_SCHEMA_VERSION) {
    const state = input as unknown as RunState;
    validateRunState(state);
    return state;
  }
  if (version === 1) {
    const legacy = input as unknown as LegacyRunStateV1;
    const migrated: RunState = {
      schemaVersion: CURRENT_RUN_STATE_SCHEMA_VERSION,
      runId: requireNonEmpty(legacy.runId, "runId"),
      status: legacy.status,
      steps: legacy.steps.map((step) => ({
        ...step,
        id: requireNonEmpty(step.id, "step.id"),
        attempts: step.attempts ?? (step.status === "running" ? 1 : 0),
      })),
      createdAt: requireFinite(legacy.createdAt, "createdAt"),
      updatedAt: requireFinite(legacy.updatedAt, "updatedAt"),
      ...(legacy.interrupt ? { interrupt: legacy.interrupt } : {}),
      ...(legacy.interrupt?.resumable ? { resumeCursor: legacy.interrupt.atStepId } : {}),
    };
    validateRunState(migrated);
    return migrated;
  }
  throw new Error(`Unsupported RunState schema version: ${String(version)}`);
}

export function validateRunState(state: RunState): void {
  if (state.schemaVersion !== CURRENT_RUN_STATE_SCHEMA_VERSION) {
    throw new Error(`Unsupported RunState schema version: ${state.schemaVersion}`);
  }
  requireNonEmpty(state.runId, "runId");
  if (!["pending", "running", "interrupted", "completed", "failed"].includes(state.status)) {
    throw new Error(`Invalid RunState status: ${state.status}`);
  }
  requireFinite(state.createdAt, "createdAt");
  requireFinite(state.updatedAt, "updatedAt");
  const seen = new Set<string>();
  for (const step of state.steps) {
    requireNonEmpty(step.id, "step.id");
    if (seen.has(step.id)) throw new Error(`Duplicate RunState step id: ${step.id}`);
    seen.add(step.id);
    if (!["pending", "running", "completed", "failed", "skipped"].includes(step.status)) {
      throw new Error(`Invalid RunState step status: ${step.status}`);
    }
    if (!Number.isInteger(step.attempts) || step.attempts < 0) {
      throw new Error(`RunState step attempts must be >= 0: ${step.id}`);
    }
  }
  if (state.status === "interrupted" && !state.interrupt) {
    throw new Error("Interrupted RunState requires interrupt metadata");
  }
  if (state.interrupt && !seen.has(state.interrupt.atStepId)) {
    throw new Error(`RunState interrupt references unknown step: ${state.interrupt.atStepId}`);
  }
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`RunState ${label} must be a non-empty string`);
  }
  return value;
}

function requireFinite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`RunState ${label} must be a finite number`);
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child !== undefined) out[key] = sortObjectKeys(child);
    }
    return out;
  }
  return value;
}

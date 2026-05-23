import { describe, it, expect } from "vitest";
import {
  CURRENT_RUN_STATE_SCHEMA_VERSION,
  RUN_STATE_SCHEMA_VERSION_SUMMARIES,
  createRunState,
  deserializeRunState,
  interruptRunState,
  migrateRunState,
  resumeRunState,
  serializeRunState,
  validateRunState,
} from "../../src/orchestration/run-state.js";

describe("versioned RunState", () => {
  it("creates a schema-versioned immutable run state", () => {
    const state = createRunState({
      runId: "run-1",
      steps: [{ id: "plan" }, { id: "execute", input: { task: "ship" } }],
      now: 10,
    });

    expect(state.schemaVersion).toBe(CURRENT_RUN_STATE_SCHEMA_VERSION);
    expect(RUN_STATE_SCHEMA_VERSION_SUMMARIES[CURRENT_RUN_STATE_SCHEMA_VERSION]).toContain(
      "resume cursor",
    );
    expect(state.steps.map((step) => step.status)).toEqual(["pending", "pending"]);
    expect(state.steps.map((step) => step.attempts)).toEqual([0, 0]);
  });

  it("serializes deterministically and deserializes through validation", () => {
    const state = createRunState({ runId: "run-1", steps: [{ id: "one" }], now: 20 });
    const serialized = serializeRunState(state);
    const reparsed = deserializeRunState(serialized);

    expect(serialized).toContain('"schemaVersion": 2');
    expect(reparsed).toEqual(state);
  });

  it("migrates v1 states by adding attempts and resumeCursor", () => {
    const migrated = migrateRunState({
      version: 1,
      runId: "legacy",
      status: "interrupted",
      createdAt: 1,
      updatedAt: 2,
      steps: [{ id: "step-a", status: "running" }],
      interrupt: { reason: "user stop", atStepId: "step-a", resumable: true },
    });

    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.steps[0]?.attempts).toBe(1);
    expect(migrated.resumeCursor).toBe("step-a");
  });

  it("interrupts and resumes only resumable interrupted runs", () => {
    const state = createRunState({ runId: "run-1", steps: [{ id: "one" }], now: 1 });
    const interrupted = interruptRunState(
      state,
      { reason: "checkpoint", atStepId: "one", resumable: true },
      2,
    );
    const resumed = resumeRunState(interrupted, 3);

    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.resumeCursor).toBe("one");
    expect(resumed.status).toBe("running");
    expect(resumed.resumeCursor).toBe("one");
    expect(resumed.interrupt).toBeUndefined();
  });

  it("fails closed for invalid states", () => {
    const state = createRunState({ runId: "run-1", steps: [{ id: "one" }], now: 1 });
    expect(() =>
      validateRunState({
        ...state,
        steps: [...state.steps, state.steps[0]!],
      }),
    ).toThrow(/Duplicate RunState step id/);
    expect(() =>
      resumeRunState(
        interruptRunState(state, { reason: "fatal", atStepId: "one", resumable: false }),
      ),
    ).toThrow(/not resumable/);
    expect(() => deserializeRunState("{bad")).toThrow(/Invalid RunState JSON/);
  });
});

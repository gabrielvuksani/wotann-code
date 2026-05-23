import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadTaskflowState, runTaskflow, type TaskflowDefinition } from "../../src/orchestration/taskflow.js";

let storageRoot: string;

beforeEach(() => {
  storageRoot = mkdtempSync(join(tmpdir(), "wotann-taskflow-"));
});

afterEach(() => {
  rmSync(storageRoot, { recursive: true, force: true });
});

describe("taskflow", () => {
  it("persists resumable wait state and resumes after the wait expires", async () => {
    const flow: TaskflowDefinition = {
      id: "wait-flow",
      steps: [
        { id: "prepare", type: "task", task: "echo", input: "ready" },
        { id: "wait", type: "wait", until: 2_000 },
        { id: "finish", type: "task", task: "append", input: "done" },
      ],
    };
    const executor = async (task: string, input: unknown) => `${task}:${String(input)}`;

    const waiting = await runTaskflow(flow, "start", {
      runId: "run-1",
      storageRoot,
      now: 1_000,
      executor,
    });
    expect(waiting.waiting).toBe(true);
    expect(waiting.state.status).toBe("waiting");
    expect(loadTaskflowState("run-1", storageRoot)?.waitingUntil).toBe(2_000);

    const resumed = await runTaskflow(flow, "start", {
      runId: "run-1",
      storageRoot,
      now: 2_500,
      executor,
    });
    expect(resumed.waiting).toBe(false);
    expect(resumed.state.status).toBe("completed");
    expect(resumed.state.output).toBe("append:done");
  });

  it("runs child taskflows under stable child run ids", async () => {
    const child: TaskflowDefinition = {
      id: "child",
      steps: [{ id: "child-step", type: "task", task: "child" }],
    };
    const parent: TaskflowDefinition = {
      id: "parent",
      steps: [{ id: "spawn", type: "child", flow: child, input: "payload" }],
    };

    const result = await runTaskflow(parent, "root", {
      runId: "parent-run",
      storageRoot,
      now: 1,
      executor: async (task, input) => `${task}:${String(input)}`,
    });

    expect(result.state.status).toBe("completed");
    expect(result.state.steps[0]).toMatchObject({
      id: "spawn",
      status: "completed",
      childRunId: "parent-run.spawn",
    });
    expect(loadTaskflowState("parent-run.spawn", storageRoot)?.output).toBe("child:payload");
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runDurable,
  inspectRun,
  type DurableStep,
} from "../../src/orchestration/durable-execution.js";

let storageRoot: string;

beforeEach(() => {
  storageRoot = mkdtempSync(join(tmpdir(), "wotann-durable-"));
});

afterEach(() => {
  rmSync(storageRoot, { recursive: true, force: true });
});

describe("durable-execution — happy path", () => {
  it("runs every step in order and returns final output", async () => {
    const steps: DurableStep<unknown, unknown>[] = [
      { name: "double", async run(input) { return (input as number) * 2; } },
      { name: "add-one", async run(input) { return (input as number) + 1; } },
    ];
    const result = await runDurable<number, number>(steps, 5, {
      runId: "test-1",
      storageRoot,
    });
    expect(result.ok).toBe(true);
    expect(result.finalOutput).toBe(11); // 5 * 2 + 1
    expect(result.stepsCompleted).toBe(2);
    expect(result.stepsSkipped).toBe(0);
  });

  it("returns initialInput when steps array is empty", async () => {
    const result = await runDurable<string, string>([], "hello", {
      runId: "test-2",
      storageRoot,
    });
    expect(result.ok).toBe(true);
    expect(result.finalOutput).toBe("hello");
    expect(result.stepsCompleted).toBe(0);
  });

  it("writes one journal file per step", async () => {
    const steps: DurableStep<unknown, unknown>[] = [
      { name: "a", async run() { return "a-out"; } },
      { name: "b", async run() { return "b-out"; } },
      { name: "c", async run() { return "c-out"; } },
    ];
    const result = await runDurable<unknown, string>(steps, null, {
      runId: "test-3",
      storageRoot,
    });
    expect(result.ok).toBe(true);
    const dir = join(storageRoot, "test-3");
    expect(existsSync(join(dir, "step_000.json"))).toBe(true);
    expect(existsSync(join(dir, "step_001.json"))).toBe(true);
    expect(existsSync(join(dir, "step_002.json"))).toBe(true);
    const entry0 = JSON.parse(readFileSync(join(dir, "step_000.json"), "utf-8"));
    expect(entry0.step).toBe("a");
    expect(entry0.output).toBe("a-out");
    expect(entry0.completedAt).not.toBeNull();
  });
});

describe("durable-execution — crash recovery", () => {
  it("skips already-completed steps when re-run with same runId", async () => {
    let firstStepCalls = 0;
    const steps: DurableStep<unknown, unknown>[] = [
      {
        name: "expensive",
        async run() {
          firstStepCalls++;
          return "computed";
        },
      },
      { name: "cheap", async run(input) { return `${input as string}/cheap`; } },
    ];
    const r1 = await runDurable(steps, null, { runId: "test-4", storageRoot });
    expect(r1.ok).toBe(true);
    expect(firstStepCalls).toBe(1);

    // Re-run with same runId — should skip step 0 and re-use cached output.
    const r2 = await runDurable(steps, null, { runId: "test-4", storageRoot });
    expect(r2.ok).toBe(true);
    expect(firstStepCalls).toBe(1); // not called again
    expect(r2.stepsSkipped).toBe(2);
    expect(r2.stepsCompleted).toBe(0);
  });

  it("forceFresh re-runs everything", async () => {
    let calls = 0;
    const steps: DurableStep<unknown, unknown>[] = [
      { name: "step", async run() { calls++; return "x"; } },
    ];
    await runDurable(steps, null, { runId: "test-5", storageRoot });
    expect(calls).toBe(1);
    await runDurable(steps, null, { runId: "test-5", storageRoot, forceFresh: true });
    expect(calls).toBe(2);
  });

  it("stops on step failure and reports error", async () => {
    const steps: DurableStep<unknown, unknown>[] = [
      { name: "step1", async run() { return "ok"; } },
      { name: "step2", async run() { throw new Error("kaboom"); } },
      { name: "step3", async run() { return "never reached"; } },
    ];
    const result = await runDurable(steps, null, { runId: "test-6", storageRoot });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("kaboom");
    expect(result.stepsCompleted).toBe(1); // only step1
  });
});

describe("durable-execution — inspectRun", () => {
  it("returns empty array for non-existent run", () => {
    const entries = inspectRun("nonexistent", storageRoot);
    expect(entries).toEqual([]);
  });

  it("returns entries in step order", async () => {
    const steps: DurableStep<unknown, unknown>[] = [
      { name: "a", async run() { return 1; } },
      { name: "b", async run() { return 2; } },
    ];
    await runDurable(steps, null, { runId: "test-7", storageRoot });
    const entries = inspectRun("test-7", storageRoot);
    expect(entries.length).toBe(2);
    expect(entries[0]?.step).toBe("a");
    expect(entries[1]?.step).toBe("b");
    expect(entries[0]?.completedAt).not.toBeNull();
  });
});

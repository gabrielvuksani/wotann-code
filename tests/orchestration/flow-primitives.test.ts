import { describe, it, expect } from "vitest";
import {
  runSequential,
  runParallel,
  runLoop,
  type FlowStep,
} from "../../src/orchestration/flow-primitives.js";

describe("runSequential", () => {
  it("runs all steps in order with allOk=true", async () => {
    const trace: number[] = [];
    const steps: FlowStep<number, number>[] = [
      (s) => {
        trace.push(s + 1);
        return s + 1;
      },
      (s) => {
        trace.push(s + 2);
        return s + 2;
      },
    ];
    const out = await runSequential(10, steps);
    expect(out.ok).toBe(true);
    expect(out.steps.length).toBe(2);
    expect(trace).toEqual([11, 12]);
  });

  it("stops on first error by default", async () => {
    const steps: FlowStep<number, number>[] = [
      () => 1,
      () => {
        throw new Error("boom");
      },
      () => 3,
    ];
    const out = await runSequential(0, steps);
    expect(out.ok).toBe(false);
    expect(out.steps.length).toBe(2);
    expect(out.stoppedAt).toBe(2);
  });

  it("continues past errors when stopOnError=false", async () => {
    const steps: FlowStep<number, number>[] = [
      () => 1,
      () => {
        throw new Error("boom");
      },
      () => 3,
    ];
    const out = await runSequential(0, steps, { stopOnError: false });
    expect(out.steps.length).toBe(3);
    expect(out.ok).toBe(false);
  });

  it("respects abort signal between steps", async () => {
    const ac = new AbortController();
    const steps: FlowStep<number, number>[] = [
      () => {
        ac.abort();
        return 1;
      },
      () => 2,
    ];
    const out = await runSequential(0, steps, { signal: ac.signal });
    expect(out.ok).toBe(false);
    expect(out.steps.length).toBe(1);
  });
});

describe("runParallel", () => {
  it("runs all steps and preserves output order", async () => {
    const steps: FlowStep<number, number>[] = [
      async (s) => {
        await new Promise((r) => setTimeout(r, 5));
        return s + 1;
      },
      async (s) => s + 2,
      async (s) => s + 3,
    ];
    const out = await runParallel(10, steps);
    expect(out.ok).toBe(true);
    expect(out.steps.length).toBe(3);
    expect(out.steps.map((s) => (s.ok ? s.output : null))).toEqual([11, 12, 13]);
  });

  it("captures thrown steps as ok=false in their slot", async () => {
    const steps: FlowStep<number, number>[] = [
      () => 1,
      () => {
        throw new Error("crash");
      },
      () => 3,
    ];
    const out = await runParallel(0, steps);
    expect(out.ok).toBe(false);
    expect(out.steps[0]?.ok).toBe(true);
    expect(out.steps[1]?.ok).toBe(false);
    expect(out.steps[2]?.ok).toBe(true);
  });

  it("respects bounded concurrency", async () => {
    let active = 0;
    let maxActive = 0;
    const steps: FlowStep<number, number>[] = Array.from({ length: 6 }, () => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return 1;
    });
    await runParallel(0, steps, { concurrency: 2 });
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it("returns empty result on empty input", async () => {
    const out = await runParallel(0, []);
    expect(out.ok).toBe(true);
    expect(out.steps.length).toBe(0);
  });
});

describe("runLoop", () => {
  it("stops when predicate is satisfied", async () => {
    let i = 0;
    const out = await runLoop(0, () => ++i, {
      maxIterations: 10,
      until: (o) => o.ok && o.output >= 3,
    });
    expect(out.stoppedReason).toBe("predicate");
    expect(out.iterations.length).toBe(3);
  });

  it("stops on max iterations", async () => {
    const out = await runLoop(0, () => 1, {
      maxIterations: 4,
      until: () => false,
    });
    expect(out.stoppedReason).toBe("max-iterations");
    expect(out.iterations.length).toBe(4);
  });

  it("stops on error by default", async () => {
    let i = 0;
    const out = await runLoop(0, () => {
      if (++i === 2) throw new Error("X");
      return i;
    }, { maxIterations: 5, until: () => false });
    expect(out.stoppedReason).toBe("error");
    expect(out.iterations.length).toBe(2);
  });

  it("rejects maxIterations < 1", async () => {
    await expect(
      runLoop(0, () => 1, { maxIterations: 0, until: () => true }),
    ).rejects.toThrow();
  });

  it("respects abort signal", async () => {
    const ac = new AbortController();
    let i = 0;
    const out = await runLoop(
      0,
      () => {
        i++;
        if (i === 1) ac.abort();
        return i;
      },
      { maxIterations: 5, until: () => false, signal: ac.signal },
    );
    expect(out.stoppedReason).toBe("abort");
  });
});

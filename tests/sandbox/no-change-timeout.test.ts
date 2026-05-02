/**
 * Unit tests for withNoChangeTimeout (deer-flow 189b824 port).
 *
 * Coverage:
 *   - Timer fires when no output, kills the child, rejects with NoChangeTimeoutError.
 *   - Timer is reset by output events.
 *   - Clean exit before timeout passes through unchanged.
 *   - Custom kill signal is honored.
 *   - Throws on invalid timeout value.
 *   - Original onOutput / kill plumbed through.
 *   - Caller-supplied clock is used (no real timers).
 */

import { describe, expect, it } from "vitest";
import {
  withNoChangeTimeout,
  NoChangeTimeoutError,
  type Clock,
  type ClockHandle,
  type SandboxRunHandle,
  type OutputListener,
} from "../../src/sandbox/no-change-timeout.js";

interface FakeTimer {
  cb: () => void;
  ms: number;
  cancelled: boolean;
}

function makeFakeClock(): { clock: Clock; timers: FakeTimer[]; fire: (i?: number) => void } {
  const timers: FakeTimer[] = [];
  const clock: Clock = {
    setTimeout: (cb, ms) => {
      const t: FakeTimer = { cb, ms, cancelled: false };
      timers.push(t);
      const handle: ClockHandle = {
        clear: () => {
          t.cancelled = true;
        },
      };
      return handle;
    },
  };
  const fire = (i = timers.length - 1): void => {
    const t = timers[i];
    if (t && !t.cancelled) t.cb();
  };
  return { clock, timers, fire };
}

interface FakeRunner {
  resolve: (v: { exitCode: number; stdout: string; stderr: string }) => void;
  reject: (e: unknown) => void;
  emit: (chunk: string, stream: "stdout" | "stderr") => void;
  killCalls: string[];
  handle: SandboxRunHandle;
}

function makeFakeRunner(): FakeRunner {
  let resolveFn: (v: { exitCode: number; stdout: string; stderr: string }) => void = () => {};
  let rejectFn: (e: unknown) => void = () => {};
  const result = new Promise<{ exitCode: number; stdout: string; stderr: string }>(
    (res, rej) => {
      resolveFn = res;
      rejectFn = rej;
    },
  );
  let listener: OutputListener | null = null;
  const killCalls: string[] = [];
  const handle: SandboxRunHandle = {
    result,
    kill: (signal) => {
      killCalls.push(signal);
    },
    onOutput: (l) => {
      listener = l;
    },
  };
  return {
    resolve: resolveFn,
    reject: rejectFn,
    emit: (chunk, stream) => listener?.(chunk, stream),
    killCalls,
    handle,
  };
}

describe("withNoChangeTimeout — happy path", () => {
  it("passes through clean exit when output is steady", async () => {
    const { clock } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 100,
      clock,
    });
    const handle = wrapped();
    runner.resolve({ exitCode: 0, stdout: "ok", stderr: "" });
    await expect(handle.result).resolves.toEqual({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
    });
    expect(runner.killCalls).toEqual([]);
  });

  it("does not kill on clean error exit", async () => {
    const { clock } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 100,
      clock,
    });
    const handle = wrapped();
    runner.reject(new Error("boom"));
    await expect(handle.result).rejects.toThrow("boom");
    expect(runner.killCalls).toEqual([]);
  });
});

describe("withNoChangeTimeout — timeout path", () => {
  it("fires kill and rejects when no output arrives", async () => {
    const { clock, fire } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 50,
      clock,
    });
    const handle = wrapped();
    // Fire the no-change timer.
    fire();
    expect(runner.killCalls).toEqual(["SIGKILL"]);
    // Now the runner resolves "successfully" (since the kill triggered exit).
    runner.resolve({ exitCode: 137, stdout: "", stderr: "" });
    await expect(handle.result).rejects.toBeInstanceOf(NoChangeTimeoutError);
  });

  it("uses custom kill signal", async () => {
    const { clock, fire } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 50,
      killSignal: "SIGTERM",
      clock,
    });
    const handle = wrapped();
    fire();
    expect(runner.killCalls).toEqual(["SIGTERM"]);
    runner.resolve({ exitCode: 143, stdout: "", stderr: "" });
    await expect(handle.result).rejects.toBeInstanceOf(NoChangeTimeoutError);
  });

  it("resets timer on output and does NOT fire if output is steady", async () => {
    const { clock, timers } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 50,
      clock,
    });
    const handle = wrapped();
    const initialTimers = timers.length;
    runner.emit("progress 1", "stdout");
    runner.emit("progress 2", "stderr");
    // Each output adds a NEW timer; previous ones get cleared.
    expect(timers.length).toBeGreaterThan(initialTimers);
    runner.resolve({ exitCode: 0, stdout: "p1p2", stderr: "" });
    await expect(handle.result).resolves.toMatchObject({ exitCode: 0 });
    // No kill call should have happened.
    expect(runner.killCalls).toEqual([]);
  });

  it("the timer only fires from the LATEST armed instance", async () => {
    const { clock, fire, timers } = makeFakeClock();
    const runner = makeFakeRunner();
    const wrapped = withNoChangeTimeout(() => runner.handle, {
      noChangeTimeoutMs: 50,
      clock,
    });
    const handle = wrapped();
    runner.emit("chunk", "stdout");
    // Fire the OLDEST timer — it should be cancelled and not kill.
    if (timers[0]) {
      expect(timers[0].cancelled).toBe(true);
    }
    // Fire the latest timer.
    fire(timers.length - 1);
    expect(runner.killCalls).toEqual(["SIGKILL"]);
    runner.resolve({ exitCode: 137, stdout: "", stderr: "" });
    await expect(handle.result).rejects.toBeInstanceOf(NoChangeTimeoutError);
  });
});

describe("withNoChangeTimeout — validation", () => {
  it("throws on zero timeout", () => {
    expect(() =>
      withNoChangeTimeout(() => makeFakeRunner().handle, { noChangeTimeoutMs: 0 }),
    ).toThrow();
  });

  it("throws on NaN timeout", () => {
    expect(() =>
      withNoChangeTimeout(() => makeFakeRunner().handle, {
        noChangeTimeoutMs: Number.NaN,
      }),
    ).toThrow();
  });

  it("throws on negative timeout", () => {
    expect(() =>
      withNoChangeTimeout(() => makeFakeRunner().handle, { noChangeTimeoutMs: -5 }),
    ).toThrow();
  });
});

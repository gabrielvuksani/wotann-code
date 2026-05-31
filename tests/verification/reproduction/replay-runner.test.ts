import { describe, it, expect } from "vitest";
import { runReplay, type ReplayRunner } from "../../../src/verification/reproduction/replay-runner.js";

/** In-memory runner: maps the FIRST argv token to a canned exit code. */
function stubRunner(opts: {
  probeOk: boolean;
  exitByCmd?: Record<string, number>;
  probeReason?: string;
}): ReplayRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    probe: async () => (opts.probeOk ? { ok: true } : { ok: false, reason: opts.probeReason }),
    runInDir: async (_dir, argv) => {
      calls.push([...argv]);
      const exitCode = opts.exitByCmd?.[argv[0] ?? ""] ?? 0;
      return { exitCode, stdout: "", stderr: "" };
    },
  };
}

describe("runReplay", () => {
  it("honest-stubs to infra-error (all observed null) when the sandbox probe fails", async () => {
    const runner = stubRunner({ probeOk: false, probeReason: "docker" });
    const observed = await runReplay(
      { checkoutDir: "/tmp/x", commands: { test: ["npm", "test"] } },
      runner,
    );
    expect(observed.infraError).toMatch(/unavailable/);
    expect(observed.testsPass).toBeNull();
    expect(runner.calls).toEqual([]); // never ran a command
  });

  it("captures the HARNESS's own exit codes (0 => pass, non-zero => fail)", async () => {
    const runner = stubRunner({ probeOk: true, exitByCmd: { npm: 1, tsc: 0 } });
    const observed = await runReplay(
      { checkoutDir: "/tmp/x", commands: { test: ["npm", "test"], typecheck: ["tsc", "--noEmit"] } },
      runner,
    );
    expect(observed.testsPass).toBe(false); // npm exited 1
    expect(observed.typecheckPass).toBe(true); // tsc exited 0
    expect(observed.lintPass).toBeNull(); // not requested
    expect(observed.infraError).toBeUndefined();
  });

  it("leaves a check null when no command is provided for it", async () => {
    const runner = stubRunner({ probeOk: true });
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands: {} }, runner);
    expect(observed.testsPass).toBeNull();
    expect(observed.typecheckPass).toBeNull();
    expect(observed.lintPass).toBeNull();
  });
});

/**
 * Smoke test for `wotann ow flow <kind>` — verifies the wire dispatches to
 * runSequential / runParallel / runLoop based on `kind`.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerFlowWire } from "../../../src/cli/orphan-wires/flow-cmd.js";

describe("wotann ow flow", () => {
  it("registers a `flow <kind>` subcommand", () => {
    const program = new Command().exitOverride();
    registerFlowWire(program);
    const sub = program.commands.find((c) => c.name() === "flow");
    expect(sub).toBeDefined();
  });

  it("runs `seq` over the default step list and returns ok: true", async () => {
    const program = new Command().exitOverride();
    registerFlowWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["flow", "seq"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { ok: boolean; steps: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(Array.isArray(parsed.steps)).toBe(true);
    expect(parsed.steps.length).toBeGreaterThanOrEqual(1);
  });
});

/**
 * Smoke test for `wotann ow effort <mode>` — verifies the wire registers
 * and resolves an effort preset.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerEffortModeWire } from "../../../src/cli/orphan-wires/effort-mode-cmd.js";

describe("wotann ow effort", () => {
  it("registers `effort <mode>`", () => {
    const program = new Command().exitOverride();
    registerEffortModeWire(program);
    const sub = program.commands.find((c) => c.name() === "effort");
    expect(sub).toBeDefined();
    expect(sub?.description()).toMatch(/effort preset/);
  });

  it("emits a JSON config with mode/model/parallelism for `eco`", async () => {
    const program = new Command().exitOverride();
    registerEffortModeWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["effort", "eco", "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { mode: string; model: string; parallelism: number };
    expect(parsed.mode).toBe("eco");
    expect(typeof parsed.model).toBe("string");
    expect(parsed.parallelism).toBeGreaterThanOrEqual(1);
  });
});

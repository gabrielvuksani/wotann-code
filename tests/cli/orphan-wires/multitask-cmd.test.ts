/**
 * Smoke test for `wotann ow multitask` — verifies arg parsing and that
 * planMultitask is invoked.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerMultitaskWire } from "../../../src/cli/orphan-wires/multitask-cmd.js";

describe("wotann ow multitask", () => {
  it("registers `multitask <prompt>` with --count option", () => {
    const program = new Command().exitOverride();
    registerMultitaskWire(program);
    const sub = program.commands.find((c) => c.name() === "multitask");
    expect(sub).toBeDefined();
    expect(sub?.description()).toMatch(/variations/i);
  });

  it("emits JSON plan with N variations when --json is set", async () => {
    const program = new Command().exitOverride();
    registerMultitaskWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["multitask", "Add OAuth", "--count", "2", "--json"], {
      from: "user",
    });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { variations: unknown[]; count: number };
    expect(parsed.count).toBe(2);
    expect(parsed.variations).toHaveLength(2);
  });
});

/**
 * Smoke test for `wotann ow private-mode show` — verifies the wire
 * registers and invokes validatePrivateMode.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerPrivateModeWire } from "../../../src/cli/orphan-wires/private-mode-cmd.js";

describe("wotann ow private-mode show", () => {
  it("registers a `private-mode show` subcommand", () => {
    const program = new Command().exitOverride();
    registerPrivateModeWire(program);
    const pm = program.commands.find((c) => c.name() === "private-mode");
    expect(pm).toBeDefined();
    const show = pm?.commands.find((c) => c.name() === "show");
    expect(show).toBeDefined();
  });

  it("emits a JSON validation envelope with --json", async () => {
    const program = new Command().exitOverride();
    registerPrivateModeWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["private-mode", "show", "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { ok: boolean; violations: unknown[]; active: unknown };
    expect(typeof parsed.ok).toBe("boolean");
    expect(Array.isArray(parsed.violations)).toBe(true);
    expect(parsed.active).toBeDefined();
  });
});

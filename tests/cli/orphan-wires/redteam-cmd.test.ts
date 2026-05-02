/**
 * Smoke test for `wotann ow redteam list` — verifies the wire registers
 * and emits every built-in redteam plugin.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerRedteamWire } from "../../../src/cli/orphan-wires/redteam-cmd.js";

describe("wotann ow redteam list", () => {
  it("registers `redteam list`", () => {
    const program = new Command().exitOverride();
    registerRedteamWire(program);
    const rt = program.commands.find((c) => c.name() === "redteam");
    expect(rt).toBeDefined();
    const list = rt?.commands.find((c) => c.name() === "list");
    expect(list).toBeDefined();
  });

  it("emits the built-in redteam plugin categories with --json", async () => {
    const program = new Command().exitOverride();
    registerRedteamWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["redteam", "list", "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as Array<{ category: string }>;
    expect(parsed.length).toBeGreaterThanOrEqual(4);
    const cats = parsed.map((p) => p.category).sort();
    expect(cats).toEqual(["harmful-content", "jailbreak", "pii-leak", "prompt-injection"]);
  });
});

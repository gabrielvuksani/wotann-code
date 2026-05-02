/**
 * Smoke test for `wotann ow handoff` — verifies executeHandoff is invoked
 * with the parsed CLI args.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerHandoffWire } from "../../../src/cli/orphan-wires/handoff-cmd.js";

describe("wotann ow handoff", () => {
  it("registers a `handoff` subcommand", () => {
    const program = new Command().exitOverride();
    registerHandoffWire(program);
    const sub = program.commands.find((c) => c.name() === "handoff");
    expect(sub).toBeDefined();
  });

  it("emits a successful handoff outcome with --json", async () => {
    const program = new Command().exitOverride();
    registerHandoffWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["handoff", "router", "specialist", "do-thing", "--json"], {
      from: "user",
    });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { ok: boolean; toAgentId: string; result?: string };
    expect(parsed.ok).toBe(true);
    expect(parsed.toAgentId).toBe("specialist");
    expect(parsed.result).toContain("do-thing");
  });
});

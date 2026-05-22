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

  it("emits a successful registry-backed handoff outcome with --json", async () => {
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

    await program.parseAsync(
      [
        "handoff",
        "planner",
        "executor",
        "do-thing",
        "--history",
        JSON.stringify([
          { type: "message", role: "user", content: "previous user" },
          { type: "function_call", name: "Bash", content: "{}" },
        ]),
        "--json",
      ],
      {
        from: "user",
      },
    );

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as {
      context: { from: string; to: string };
      downstreamInput: { input_history: Array<{ content: string }>; input_items?: unknown[] };
    };
    expect(parsed.context.from).toBe("planner");
    expect(parsed.context.to).toBe("executor");
    expect(parsed.downstreamInput.input_history[0]?.content).toContain("previous user");
    expect(parsed.downstreamInput.input_history[0]?.content).not.toContain("Bash");
    expect(parsed.downstreamInput.input_items).toEqual([
      { type: "message", role: "user", content: "do-thing" },
    ]);
  });

  it("rejects unregistered source agents instead of fabricating an echo agent", async () => {
    const program = new Command().exitOverride();
    registerHandoffWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["handoff", "ghost", "executor", "do-thing"], {
      from: "user",
    });

    exitSpy.mockRestore();
    stderrSpy.mockRestore();

    expect(writes.join("")).toContain('unknown source agent "ghost"');
  });
});

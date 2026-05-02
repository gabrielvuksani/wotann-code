/**
 * Smoke test for `wotann ow prompts list` — verifies that the corpus
 * wire registers and emits each entry.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerPromptCorpusWire } from "../../../src/cli/orphan-wires/prompt-corpus-cmd.js";

describe("wotann ow prompts list", () => {
  it("registers `prompts list` subcommand", () => {
    const program = new Command().exitOverride();
    registerPromptCorpusWire(program);
    const prompts = program.commands.find((c) => c.name() === "prompts");
    expect(prompts).toBeDefined();
    const list = prompts?.commands.find((c) => c.name() === "list");
    expect(list).toBeDefined();
  });

  it("emits a JSON array of corpus entries", async () => {
    const program = new Command().exitOverride();
    registerPromptCorpusWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["prompts", "list", "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as Array<{ id: string }>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThan(0);
    expect(typeof parsed[0]?.id).toBe("string");
  });
});

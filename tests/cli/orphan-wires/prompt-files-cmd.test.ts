/**
 * Smoke test for `wotann ow prompts files` — verifies the loader registers
 * and lists files from a custom --dir.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerPromptFilesWire } from "../../../src/cli/orphan-wires/prompt-files-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-prompts-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("wotann ow prompts files", () => {
  it("registers a `prompts files` subcommand", () => {
    const program = new Command().exitOverride();
    registerPromptFilesWire(program);
    const prompts = program.commands.find((c) => c.name() === "prompts");
    expect(prompts).toBeDefined();
    const files = prompts?.commands.find((c) => c.name() === "files");
    expect(files).toBeDefined();
  });

  it("lists prompt files in a custom directory", async () => {
    writeFileSync(join(tmp, "review.md"), "---\ndescription: review pr\n---\nbody\n");

    const program = new Command().exitOverride();
    registerPromptFilesWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["prompts", "files", "--dir", tmp, "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as Array<{ name: string; description: string }>;
    expect(parsed.length).toBe(1);
    expect(parsed[0]?.name).toBe("review");
  });
});

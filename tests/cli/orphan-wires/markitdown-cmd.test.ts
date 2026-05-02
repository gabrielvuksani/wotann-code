/**
 * Smoke test for `wotann ow markitdown <file>` — verifies the wire calls
 * convertToMarkdown for a plain text file and emits the body to stdout.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerMarkitdownWire } from "../../../src/cli/orphan-wires/markitdown-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-markitdown-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("wotann ow markitdown", () => {
  it("registers `markitdown <file>` with --json option", () => {
    const program = new Command().exitOverride();
    registerMarkitdownWire(program);
    const sub = program.commands.find((c) => c.name() === "markitdown");
    expect(sub).toBeDefined();
  });

  it("converts a .txt file to markdown and prints it", async () => {
    const txt = join(tmp, "notes.txt");
    writeFileSync(txt, "hello world", "utf8");

    const program = new Command().exitOverride();
    registerMarkitdownWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["markitdown", txt, "--json"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    const parsed = JSON.parse(printed) as { ok: boolean; kind: string };
    expect(parsed.ok).toBe(true);
    expect(parsed.kind).toBe("text");
  });
});

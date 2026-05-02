/**
 * Smoke test for `wotann ow outline <file>` — verifies the wire parses
 * args, infers language from the extension, and invokes outlineCode.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerOutlineWire } from "../../../src/cli/orphan-wires/outline-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-outline-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("wotann ow outline", () => {
  it("registers `outline <file>` with a regex-fallback description", () => {
    const program = new Command().exitOverride();
    registerOutlineWire(program);
    const sub = program.commands.find((c) => c.name() === "outline");
    expect(sub).toBeDefined();
    expect(sub?.description()).toMatch(/regex fallback/i);
  });

  it("emits an outline for a TypeScript file with one function", async () => {
    const tsPath = join(tmp, "sample.ts");
    writeFileSync(tsPath, "export function helloWorld() {}\n", "utf8");

    const program = new Command().exitOverride();
    registerOutlineWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["outline", tsPath], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    expect(printed).toContain("Outline (ts)");
    expect(printed).toContain("helloWorld");
  });
});

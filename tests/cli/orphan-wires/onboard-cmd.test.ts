/**
 * Smoke test for `wotann ow onboard` — verifies the wire parses args and
 * invokes buildOnboardTour on the cwd, producing non-empty output.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerOnboardWire } from "../../../src/cli/orphan-wires/onboard-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-onboard-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("wotann ow onboard", () => {
  it("registers an `onboard` subcommand with the expected description", () => {
    const program = new Command().exitOverride();
    registerOnboardWire(program);
    const sub = program.commands.find((c) => c.name() === "onboard");
    expect(sub).toBeDefined();
    expect(sub?.description()).toMatch(/Continue\.dev/);
  });

  it("parses --cwd and prints a tour title for that directory", async () => {
    writeFileSync(join(tmp, "README.md"), "# tour test\nbody", "utf8");
    const program = new Command().exitOverride();
    registerOnboardWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["onboard", "--cwd", tmp], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    expect(printed).toContain("Onboarding tour:");
    expect(printed).toContain(tmp);
  });
});

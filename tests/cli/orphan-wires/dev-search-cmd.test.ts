/**
 * Smoke test for `wotann ow dev-search <query>` — verifies the wire
 * builds a site-restricted query string.
 */

import { describe, it, expect, vi } from "vitest";
import { Command } from "commander";

import { registerDevSearchWire } from "../../../src/cli/orphan-wires/dev-search-cmd.js";

describe("wotann ow dev-search", () => {
  it("registers a `dev-search <query>` subcommand", () => {
    const program = new Command().exitOverride();
    registerDevSearchWire(program);
    const sub = program.commands.find((c) => c.name() === "dev-search");
    expect(sub).toBeDefined();
  });

  it("prints a query string with site: clauses for the default domain bank", async () => {
    const program = new Command().exitOverride();
    registerDevSearchWire(program);

    const writes: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(typeof chunk === "string" ? chunk : String(chunk));
        return true;
      });

    await program.parseAsync(["dev-search", "rust async traits"], { from: "user" });

    stdoutSpy.mockRestore();
    exitSpy.mockRestore();

    const printed = writes.join("");
    expect(printed).toContain("rust async traits");
    expect(printed).toContain("site:github.com");
    expect(printed).toContain("site:stackoverflow.com");
  });
});

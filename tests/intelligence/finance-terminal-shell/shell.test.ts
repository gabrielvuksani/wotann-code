import { describe, it, expect } from "vitest";
import {
  TerminalShell,
  parseInput,
  formatHelp,
  type CommandSpec,
} from "../../../src/intelligence/finance-terminal-shell/shell.js";

function specs(): readonly CommandSpec[] {
  return [
    {
      name: "HELP",
      description: "Show help",
      minArgs: 0,
      maxArgs: 0,
      handler: async () => ({ ok: true, output: "ok" }),
    },
    {
      name: "ECHO",
      description: "Echo args back",
      minArgs: 1,
      handler: async (args) => ({ ok: true, output: args.join(" ") }),
    },
    {
      name: "BOOM",
      description: "Throws",
      minArgs: 0,
      handler: async () => {
        throw new Error("kaboom");
      },
    },
  ];
}

describe("finance-terminal-shell/shell", () => {
  it("parseInput: empty string -> null", () => {
    expect(parseInput("")).toBeNull();
    expect(parseInput("   ")).toBeNull();
  });

  it("parseInput: uppercases command", () => {
    const p = parseInput("echo hello world");
    expect(p?.command).toBe("ECHO");
    expect(p?.args).toEqual(["hello", "world"]);
  });

  it("constructor rejects duplicate command", () => {
    expect(
      () =>
        new TerminalShell([
          { name: "X", description: "x", minArgs: 0, handler: async () => ({ ok: true, output: "" }) },
          { name: "x", description: "x", minArgs: 0, handler: async () => ({ ok: true, output: "" }) },
        ]),
    ).toThrow(/duplicate/);
  });

  it("execute: unknown command -> typed error result", async () => {
    const sh = new TerminalShell(specs());
    const r = await sh.execute("UNKNOWN");
    expect(r.ok).toBe(false);
    expect(r.errorMessage).toContain("unknown command");
  });

  it("execute: minArgs enforced", async () => {
    const sh = new TerminalShell(specs());
    const r = await sh.execute("ECHO");
    expect(r.ok).toBe(false);
    expect(r.errorMessage).toContain("requires");
  });

  it("execute: maxArgs enforced", async () => {
    const sh = new TerminalShell(specs());
    const r = await sh.execute("HELP foo");
    expect(r.ok).toBe(false);
  });

  it("execute: handler throw returns ok:false (does not throw)", async () => {
    const sh = new TerminalShell(specs());
    const r = await sh.execute("BOOM");
    expect(r.ok).toBe(false);
    expect(r.errorMessage).toContain("kaboom");
  });

  it("execute: success path runs handler", async () => {
    const sh = new TerminalShell(specs());
    const r = await sh.execute("echo hello");
    expect(r.ok).toBe(true);
    expect(r.output).toBe("hello");
  });

  it("formatHelp lists commands sorted alphabetically", () => {
    const sh = new TerminalShell(specs());
    const help = formatHelp(sh);
    expect(help).toContain("BOOM");
    expect(help).toContain("ECHO");
    expect(help).toContain("HELP");
    expect(help.indexOf("BOOM")).toBeLessThan(help.indexOf("ECHO"));
  });
});

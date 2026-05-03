/**
 * Smoke test for `wotann ow assert run <case-file>` — verifies the wire
 * loads JSON, evaluates assertions, and prints a structured summary.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerPromptfooAssertWire } from "../../src/cli/orphan-wires/promptfoo-assert-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-assert-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("wotann ow assert", () => {
  it("registers `assert` subcommand", () => {
    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);
    const sub = program.commands.find((c) => c.name() === "assert");
    expect(sub).toBeDefined();
    const run = sub?.commands.find((c) => c.name() === "run");
    expect(run).toBeDefined();
  });

  it("evaluates a passing case file and exits 0", async () => {
    const file = join(tmp, "cases.json");
    writeFileSync(
      file,
      JSON.stringify([
        {
          id: "happy",
          output: "hello world",
          assertions: [
            { type: "contains", value: "hello" },
            { type: "ends-with", value: "world" },
          ],
        },
      ]),
    );

    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);

    const writes: string[] = [];
    const errors: string[] = [];
    let exitCode: number | undefined;
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCode = code;
    }) as never);
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      writes.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });

    await program.parseAsync(["assert", "run", file], { from: "user" });

    outSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();

    expect(exitCode).toBe(0);
    const out = writes.join("");
    expect(out).toContain("passed=1");
    expect(out).toContain("PASS happy");
  });

  it("evaluates a failing case file and exits 1 with verbose reasoning", async () => {
    const file = join(tmp, "fail.json");
    writeFileSync(
      file,
      JSON.stringify([
        {
          id: "sad",
          output: "hello",
          assertions: [{ type: "contains", value: "missing" }],
        },
      ]),
    );

    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);

    const writes: string[] = [];
    let exitCode: number | undefined;
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCode = code;
    }) as never);
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      writes.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });

    await program.parseAsync(["assert", "run", file], { from: "user" });

    outSpy.mockRestore();
    exitSpy.mockRestore();

    expect(exitCode).toBe(1);
    const out = writes.join("");
    expect(out).toContain("FAIL sad");
    expect(out).toContain("missing");
  });

  it("returns exit 1 with stderr error on missing file", async () => {
    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);
    let exitCode: number | undefined;
    const errors: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCode = code;
      throw new Error("__exit__");
    }) as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });

    try {
      await program.parseAsync(["assert", "run", "/does/not/exist.json"], { from: "user" });
    } catch (err) {
      // process.exit -> thrown, caught here.
      void err;
    }
    errSpy.mockRestore();
    exitSpy.mockRestore();
    expect(exitCode).toBe(1);
    expect(errors.join("")).toContain("cannot read");
  });

  it("returns exit 1 on invalid JSON", async () => {
    const file = join(tmp, "bad.json");
    writeFileSync(file, "{not json");
    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);
    let exitCode: number | undefined;
    const errors: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCode = code;
      throw new Error("__exit__");
    }) as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });
    try {
      await program.parseAsync(["assert", "run", file], { from: "user" });
    } catch (err) {
      void err;
    }
    errSpy.mockRestore();
    exitSpy.mockRestore();
    expect(exitCode).toBe(1);
    expect(errors.join("")).toContain("invalid JSON");
  });

  it("returns exit 1 on schema mismatch", async () => {
    const file = join(tmp, "schema.json");
    writeFileSync(file, JSON.stringify({ not: "an array" }));
    const program = new Command().exitOverride();
    registerPromptfooAssertWire(program);
    let exitCode: number | undefined;
    const errors: string[] = [];
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      exitCode = code;
      throw new Error("__exit__");
    }) as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === "string" ? chunk : String(chunk));
      return true;
    });
    try {
      await program.parseAsync(["assert", "run", file], { from: "user" });
    } catch (err) {
      void err;
    }
    errSpy.mockRestore();
    exitSpy.mockRestore();
    expect(exitCode).toBe(1);
    expect(errors.join("")).toContain("must be an array");
  });
});

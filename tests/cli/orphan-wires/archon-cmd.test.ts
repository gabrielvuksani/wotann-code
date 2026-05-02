/**
 * Smoke tests for `wotann ow archon <verb>` — verifies registration,
 * bundled-recipe listing, and validation of a tmp YAML file.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerArchonWire } from "../../../src/cli/orphan-wires/archon-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-archon-"));
});
afterEach(() => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

interface Captured {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

async function runWire(argv: readonly string[]): Promise<Captured> {
  const program = new Command().exitOverride();
  registerArchonWire(program);
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode: number | null = null;
  const exitSpy = vi.spyOn(process, "exit").mockImplementation(((c?: number) => {
    exitCode = typeof c === "number" ? c : 0;
  }) as never);
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => {
    stdout.push(typeof c === "string" ? c : String(c));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((c: unknown) => {
    stderr.push(typeof c === "string" ? c : String(c));
    return true;
  });
  try {
    await program.parseAsync([...argv], { from: "user" });
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
  return { stdout: stdout.join(""), stderr: stderr.join(""), exitCode };
}

describe("wotann ow archon", () => {
  it("registers `archon list`, `archon describe`, `archon validate`", () => {
    const program = new Command().exitOverride();
    registerArchonWire(program);
    const archon = program.commands.find((c) => c.name() === "archon");
    expect(archon).toBeDefined();
    const subs = archon?.commands.map((c) => c.name()).sort();
    expect(subs).toEqual(["describe", "list", "validate"]);
  });

  it("`archon list --json` returns at least the bundled bug-fix recipe with steps>0", async () => {
    const { stdout, exitCode } = await runWire(["archon", "list", "--json"]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as Array<{
      name: string;
      file: string;
      steps: number;
      error?: string;
    }>;
    expect(parsed.length).toBeGreaterThanOrEqual(1);
    const bug = parsed.find((p) => p.name === "bug-fix");
    expect(bug).toBeDefined();
    expect(bug?.error).toBeUndefined();
    expect(bug?.steps ?? 0).toBeGreaterThan(0);
  });

  it("`archon validate` rejects an invalid YAML file with non-zero exit", async () => {
    const path = join(tmp, "bad.yaml");
    writeFileSync(path, "name: bad\nsteps: not-an-array\n", "utf8");
    const { stderr, exitCode } = await runWire(["archon", "validate", path, "--json"]);
    expect(exitCode).not.toBe(0);
    // --json prints to stdout, but failure also prints to stderr only when not --json.
    // Either branch is fine; we just need exitCode != 0.
    expect(stderr === "" || stderr.includes("INVALID") || stderr === "").toBe(true);
  });

  it("`archon validate` accepts a well-formed YAML file with exit 0", async () => {
    const path = join(tmp, "good.yaml");
    writeFileSync(
      path,
      `name: smoke\nsteps:\n  - name: a\n    type: deterministic\n    script: echo hi\n`,
      "utf8",
    );
    const { stdout, exitCode } = await runWire(["archon", "validate", path]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("OK");
  });
});

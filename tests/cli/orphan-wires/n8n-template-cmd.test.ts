/**
 * Smoke tests for `wotann ow n8n <verb>` — verifies registration,
 * bundled-template listing, validate behavior on bad/good JSON.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerN8nTemplateWire } from "../../../src/cli/orphan-wires/n8n-template-cmd.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ow-n8n-"));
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
  registerN8nTemplateWire(program);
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

describe("wotann ow n8n", () => {
  it("registers `n8n list`, `n8n describe`, `n8n validate`", () => {
    const program = new Command().exitOverride();
    registerN8nTemplateWire(program);
    const n8n = program.commands.find((c) => c.name() === "n8n");
    expect(n8n).toBeDefined();
    const subs = n8n?.commands.map((c) => c.name()).sort();
    expect(subs).toEqual(["describe", "list", "validate"]);
  });

  it("`n8n list --json` returns at least one bundled template with nodes", async () => {
    const { stdout, exitCode } = await runWire(["n8n", "list", "--json"]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout) as {
      templates: Array<{ id: string; name: string; nodes: unknown[] }>;
      errors: string[];
    };
    expect(parsed.templates.length).toBeGreaterThanOrEqual(1);
    expect(parsed.templates[0].nodes.length).toBeGreaterThan(0);
    expect(parsed.errors).toEqual([]);
  });

  it("`n8n validate` rejects an invalid template JSON with non-zero exit", async () => {
    const path = join(tmp, "bad.json");
    writeFileSync(path, JSON.stringify({ id: "x" }), "utf8");
    const { exitCode, stdout, stderr } = await runWire(["n8n", "validate", path, "--json"]);
    expect(exitCode).not.toBe(0);
    const result = JSON.parse(stdout) as { ok: boolean; errors?: string[] };
    expect(result.ok).toBe(false);
    expect(stderr).toBe("");
  });

  it("`n8n validate` accepts a well-formed template", async () => {
    const path = join(tmp, "good.json");
    const tpl = {
      id: "smoke",
      name: "Smoke",
      description: "Smoke test template",
      trigger: { kind: "manual" },
      nodes: [{ id: "n1", tool: "noop", inputs: {} }],
      tags: ["smoke"],
    };
    writeFileSync(path, JSON.stringify(tpl), "utf8");
    const { stdout, exitCode } = await runWire(["n8n", "validate", path]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("OK");
  });
});

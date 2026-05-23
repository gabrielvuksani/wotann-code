import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

describe("TerminalBench publication scripts", () => {
  let tmp: string | null = null;

  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = null;
  });

  it("benchmark-terminal-bench exposes a help screen", () => {
    const out = execFileSync("node", ["scripts/benchmark-terminal-bench.mjs", "--help"], {
      cwd: process.cwd(),
      encoding: "utf-8",
    });

    expect(out).toContain("TerminalBench nightly runner");
    expect(out).toContain("--require-real");
  });

  it("update-benchmarks-md appends a TerminalBench score block", () => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-tb-doc-"));
    const input = join(tmp, "terminal-bench.json");
    const doc = join(tmp, "BENCHMARKS.md");
    writeFileSync(
      input,
      JSON.stringify({
        benchmark: "terminal-bench",
        timestamp: "2026-05-19T00:00:00.000Z",
        totalTasks: 8,
        completedTasks: 3,
        passAt1: 0.375,
        averageScore: 0.42,
        medianDurationMs: 1200,
        mode: "real",
      }),
    );
    writeFileSync(doc, "# Benchmarks\n\n");

    execFileSync("node", ["scripts/update-benchmarks-md.mjs", "--in", input, "--doc", doc], {
      cwd: process.cwd(),
      encoding: "utf-8",
    });

    const updated = readFileSync(doc, "utf-8");
    expect(updated).toContain("## TerminalBench");
    expect(updated).toContain("37.5%");
    expect(updated).toContain("| 2026-05-19 | terminal-bench | real | 8 | 37.5% | 42.0% |");
  });
});

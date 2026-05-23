import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("LongMemEval publication script", () => {
  it("exposes a help screen", () => {
    const out = execFileSync("node", ["scripts/benchmark-longmemeval.mjs", "--help"], {
      cwd: process.cwd(),
      encoding: "utf-8",
    });

    expect(out).toContain("LongMemEval nightly runner");
    expect(out).toContain("--variant");
  });

  it("does not hardcode a judge provider endpoint or model", () => {
    const source = readFileSync("scripts/benchmark-longmemeval.mjs", "utf-8");

    expect(source).not.toContain("api.anthropic.com");
    expect(source).not.toContain("claude-haiku");
  });
});

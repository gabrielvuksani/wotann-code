/**
 * Tests for `wotann model-info <modelId>` CLI verb.
 *
 * The verb is a pure local lookup wrapping model-size-classifier +
 * amplifier-config-selector. Tests spawn the actual binary (dist or
 * tsx fallback — same pattern as tests/cli/shells-command.test.ts) so
 * the command-line parser + dispatcher are exercised end-to-end.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const NODE_BIN = process.execPath;
const DIST_ENTRY = resolve(__dirname, "..", "..", "dist", "index.js");
const SRC_ENTRY = resolve(__dirname, "..", "..", "src", "index.ts");
const IS_WINDOWS = process.platform === "win32";
// On Windows, npm installs both `tsx` (Unix shim) and `tsx.cmd` (cmd wrapper).
// spawnSync without `shell: true` requires the .cmd suffix to execute.
const TSX_BIN = resolve(
  __dirname,
  "..",
  "..",
  "node_modules",
  ".bin",
  IS_WINDOWS ? "tsx.cmd" : "tsx",
);

function pickInvocation(): { bin: string; args: string[]; shell: boolean } {
  if (existsSync(DIST_ENTRY)) return { bin: NODE_BIN, args: [DIST_ENTRY], shell: false };
  // shell:true on Windows lets cmd resolve `.cmd` shims robustly even when
  // the file probe above misses an unusual layout.
  return { bin: TSX_BIN, args: [SRC_ENTRY], shell: IS_WINDOWS };
}

function run(extraArgs: readonly string[]): { stdout: string; status: number } {
  const cleanEnv: Record<string, string> = {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "/tmp",
  };
  // Windows: APPDATA + SYSTEMROOT are required for many node internals
  // (npm cache, OS calls). Without them, spawned node can fail before
  // CLI dispatch and return status null.
  if (IS_WINDOWS) {
    if (process.env["APPDATA"]) cleanEnv["APPDATA"] = process.env["APPDATA"];
    if (process.env["LOCALAPPDATA"]) cleanEnv["LOCALAPPDATA"] = process.env["LOCALAPPDATA"];
    if (process.env["SYSTEMROOT"]) cleanEnv["SYSTEMROOT"] = process.env["SYSTEMROOT"];
    if (process.env["USERPROFILE"]) cleanEnv["USERPROFILE"] = process.env["USERPROFILE"];
    if (process.env["TEMP"]) cleanEnv["TEMP"] = process.env["TEMP"];
  }
  const { bin, args, shell } = pickInvocation();
  const r = spawnSync(bin, [...args, "model-info", ...extraArgs], {
    env: cleanEnv,
    encoding: "utf-8",
    timeout: 30_000,
    shell,
  });
  return { stdout: r.stdout, status: r.status ?? -1 };
}

describe("wotann model-info — human-readable output", () => {
  it("classifies a 7B model as SMALL", () => {
    const { stdout, status } = run(["qwen2.5-coder:7b"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/Tier:\s+SMALL/);
    expect(stdout).toMatch(/Params \(B\): 7/);
  });

  it("classifies claude-opus-4-7 as LARGE", () => {
    const { stdout, status } = run(["claude-opus-4-7"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/Tier:\s+LARGE/);
  });

  it("classifies unknown model name as UNKNOWN", () => {
    const { stdout, status } = run(["custom-finetune-2026"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/Tier:\s+UNKNOWN/);
    expect(stdout).toMatch(/Params \(B\): unknown/);
  });

  it("shows the recommended mandatoryRetrieval=true for tiny models", () => {
    const { stdout, status } = run(["gemma-2b"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/Tier:\s+TINY/);
    expect(stdout).toMatch(/mandatoryRetrieval\s+true/);
    expect(stdout).toMatch(/reasoningBudgetMultiplier\s+1\.5x/);
  });

  it("shows the recommended mandatoryRetrieval=false for large models", () => {
    const { stdout, status } = run(["claude-opus-4-7"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/mandatoryRetrieval\s+false/);
    expect(stdout).toMatch(/reasoningBudgetMultiplier\s+1x/);
  });
});

describe("wotann model-info --json", () => {
  it("emits valid JSON containing classification + profile + config", () => {
    const { stdout, status } = run(["qwen2.5-coder:7b", "--json"]);
    expect(status).toBe(0);
    const parsed = JSON.parse(stdout) as {
      classification: { tier: string; paramsB: number };
      profile: { verifierSamplingRate: number };
      config: { mandatoryRetrieval: boolean };
    };
    expect(parsed.classification.tier).toBe("small");
    expect(parsed.classification.paramsB).toBe(7);
    expect(parsed.profile.verifierSamplingRate).toBe(0.75);
    expect(parsed.config.mandatoryRetrieval).toBe(true);
  });
});

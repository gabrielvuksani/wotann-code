/**
 * npx-self-update-hint — verifies the stale-cache nudge appears only
 * when (a) wotann is running from an npx cache slot, AND (b) the
 * registry "latest" version is strictly newer than the running one,
 * AND (c) the environment is interactive + non-CI. Failure of any
 * branch must NOT block startup (hint is best-effort).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareVersions,
  isRunningFromNpxCache,
  printNpxUpgradeHint,
} from "../../src/cli/npx-self-update-hint.js";

const ORIGINAL_CI = process.env["CI"];
const ORIGINAL_IS_TTY = process.stdout.isTTY;

beforeEach(() => {
  delete process.env["CI"];
  // Force "interactive" for tests that don't specifically test the non-TTY skip
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: true,
  });
});

afterEach(() => {
  if (ORIGINAL_CI === undefined) delete process.env["CI"];
  else process.env["CI"] = ORIGINAL_CI;
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: ORIGINAL_IS_TTY,
  });
});

describe("isRunningFromNpxCache", () => {
  it("detects POSIX npx cache paths", () => {
    expect(isRunningFromNpxCache("/Users/x/.npm/_npx/abc123/node_modules/wotann/dist")).toBe(true);
  });
  it("detects Windows-style npm cache paths via normalization", () => {
    expect(
      isRunningFromNpxCache("C:\\Users\\x\\AppData\\Local\\npm-cache\\_npx\\abc123\\node_modules\\wotann"),
    ).toBe(true);
  });
  it("returns false for global install paths", () => {
    expect(isRunningFromNpxCache("/usr/local/lib/node_modules/wotann/dist")).toBe(false);
    expect(isRunningFromNpxCache("/opt/homebrew/lib/node_modules/wotann/dist")).toBe(false);
    expect(isRunningFromNpxCache("/Users/x/.nvm/versions/node/v22/lib/node_modules/wotann/dist")).toBe(false);
  });
  it("returns false for an arbitrary dev path", () => {
    expect(isRunningFromNpxCache("/Users/x/Desktop/wotann/dist")).toBe(false);
  });
});

describe("compareVersions", () => {
  it("returns 0 for equal versions", () => {
    expect(compareVersions("0.5.91", "0.5.91")).toBe(0);
  });
  it("returns -1 when first is older (patch)", () => {
    expect(compareVersions("0.5.90", "0.5.91")).toBe(-1);
  });
  it("returns 1 when first is newer (minor)", () => {
    expect(compareVersions("0.6.0", "0.5.91")).toBe(1);
  });
  it("handles unequal segment lengths", () => {
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0", "1.0.1")).toBe(-1);
  });
  it("strips prerelease trailers and compares numeric prefix", () => {
    expect(compareVersions("0.5.91", "0.5.91-rc.1")).toBe(0);
    expect(compareVersions("0.5.92-beta.1", "0.5.91")).toBe(1);
  });
  it("treats non-numeric segments as 0", () => {
    expect(compareVersions("garbage", "0.0.0")).toBe(0);
    expect(compareVersions("garbage", "0.0.1")).toBe(-1);
  });
});

describe("printNpxUpgradeHint", () => {
  const NPX_DIR = "/Users/x/.npm/_npx/abc/node_modules/wotann/dist";
  const GLOBAL_DIR = "/usr/local/lib/node_modules/wotann/dist";

  it("prints the hint when running from npx cache AND a newer version exists", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).not.toBeNull();
    const joined = writes.join("");
    expect(joined).toContain("v0.5.91");
    expect(joined).toContain("v0.5.92");
    expect(joined).toContain("npx --yes -p wotann@latest wotann");
  });

  it("skips silently when running from a global install", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: GLOBAL_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("skips when current version equals latest", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.91",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("skips when current version is NEWER than registry (dev/pre-release builds)", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.6.0",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.91",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("skips when fetchLatest returns null (network down / timeout / 5xx)", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => null,
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("never throws when fetchLatest rejects", async () => {
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => {
        throw new Error("ENETUNREACH");
      },
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("skips in CI environment by default", async () => {
    process.env["CI"] = "true";
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("respects skipInCI=false override", async () => {
    process.env["CI"] = "true";
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
      skipInCI: false,
    });
    expect(printed).not.toBeNull();
    expect(writes.join("")).toContain("v0.5.92");
  });

  it("skips when stdout is not a TTY (default skipNonInteractive)", async () => {
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
    });
    expect(printed).toBeNull();
    expect(writes.join("")).toBe("");
  });

  it("respects skipNonInteractive=false override", async () => {
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
    const writes: string[] = [];
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: { write: (s: string) => writes.push(s) },
      skipNonInteractive: false,
    });
    expect(printed).not.toBeNull();
  });

  it("swallows stderr write errors", async () => {
    const printed = await printNpxUpgradeHint({
      currentVersion: "0.5.91",
      currentDirname: NPX_DIR,
      fetchLatest: async () => "0.5.92",
      stderr: {
        write: () => {
          throw new Error("EPIPE");
        },
      },
    });
    expect(printed).toBeNull();
  });
});

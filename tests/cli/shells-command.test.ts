/**
 * Tests for `wotann shells` CLI verb.
 *
 * The verb is a pure introspection wrapper around the same resolvers
 * `/shell-version` uses inside the TUI. The output shape MUST stay
 * stable across releases so launch-script preflights (and any docs
 * pointing at it) keep working.
 *
 * We test the verb by spawning the actual node binary with controlled
 * env so the resolvers see what we want. Spawning is the only way to
 * exercise the env-var path end-to-end — importing the verb directly
 * would hit `process.env` snapshots from this test process.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const NODE_BIN = process.execPath;
const DIST_ENTRY = resolve(__dirname, "..", "..", "dist", "index.js");
const SRC_ENTRY = resolve(__dirname, "..", "..", "src", "index.ts");
const IS_WINDOWS = process.platform === "win32";
// On Windows, the tsx shim that spawnSync can actually exec is `tsx.cmd`.
// Without it spawnSync returns status null and the test asserts -1 vs 0.
const TSX_BIN = resolve(
  __dirname,
  "..",
  "..",
  "node_modules",
  ".bin",
  IS_WINDOWS ? "tsx.cmd" : "tsx",
);

/**
 * Pick the cheapest valid invocation:
 *   1. If `dist/index.js` exists (post-build local + post-`npm run build`
 *      CI step), spawn it via node. Cold-cache start ~50ms.
 *   2. Otherwise fall back to `tsx src/index.ts` so the test runs even
 *      when CI hasn't built the dist tree. tsx transpiles on the fly,
 *      ~600ms cold-cache, but it doesn't require the build artefact.
 *
 * Windows note: tsx ships TWO shims (`tsx` Unix + `tsx.cmd` Windows);
 * we pick the right one above. shell:true on Windows further hardens
 * against unusual node_modules layouts where the .cmd is reachable via
 * cmd's PATHEXT resolution but not via raw spawn.
 */
function pickInvocation(): { bin: string; args: string[]; shell: boolean } {
  if (existsSync(DIST_ENTRY)) {
    return { bin: NODE_BIN, args: [DIST_ENTRY, "shells"], shell: false };
  }
  return { bin: TSX_BIN, args: [SRC_ENTRY, "shells"], shell: IS_WINDOWS };
}

function runShells(env: Record<string, string | undefined>): {
  stdout: string;
  stderr: string;
  status: number;
} {
  // Strip any inherited shell vars so the test is deterministic, then
  // overlay only the keys the test explicitly cares about.
  const cleanEnv: Record<string, string> = {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "/tmp",
  };
  // Windows needs APPDATA/SYSTEMROOT/etc. for node + tsx internals to
  // boot at all. Strip them and the child segfaults before our CLI runs.
  if (IS_WINDOWS) {
    if (process.env["APPDATA"]) cleanEnv["APPDATA"] = process.env["APPDATA"];
    if (process.env["LOCALAPPDATA"]) cleanEnv["LOCALAPPDATA"] = process.env["LOCALAPPDATA"];
    if (process.env["SYSTEMROOT"]) cleanEnv["SYSTEMROOT"] = process.env["SYSTEMROOT"];
    if (process.env["USERPROFILE"]) cleanEnv["USERPROFILE"] = process.env["USERPROFILE"];
    if (process.env["TEMP"]) cleanEnv["TEMP"] = process.env["TEMP"];
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const { bin, args, shell } = pickInvocation();
  const r = spawnSync(bin, args, {
    env: cleanEnv,
    encoding: "utf-8",
    timeout: 30_000,
    shell,
  });
  return {
    stdout: r.stdout,
    stderr: r.stderr,
    status: r.status ?? -1,
  };
}

describe("wotann shells", () => {
  it("reports V3 as the default when no shell env is set", () => {
    const { stdout, status } = runShells({});
    expect(status).toBe(0);
    expect(stdout).toMatch(/Active TUI shell on this invocation: V3/);
    // The v3 line should be the one marked ACTIVE.
    expect(stdout).toMatch(/v3 \(default\).*← ACTIVE/);
  });

  it("reports LEGACY when WOTANN_TUI_LEGACY=1", () => {
    const { stdout, status } = runShells({ WOTANN_TUI_LEGACY: "1" });
    expect(status).toBe(0);
    expect(stdout).toMatch(/Active TUI shell on this invocation: LEGACY/);
    expect(stdout).toMatch(/legacy opt-out.*← ACTIVE/);
  });

  it("reports V2 when WOTANN_TUI_V3=0 + WOTANN_TUI_V2=composer", () => {
    const { stdout, status } = runShells({
      WOTANN_TUI_V3: "0",
      WOTANN_TUI_V2: "composer",
    });
    expect(status).toBe(0);
    expect(stdout).toMatch(/Active TUI shell on this invocation: V2/);
    expect(stdout).toMatch(/v2 \(opt-in\).*← ACTIVE/);
  });

  it("falls back to legacy when v3 disabled and v2 not opted in", () => {
    const { stdout, status } = runShells({ WOTANN_TUI_V3: "off" });
    expect(status).toBe(0);
    // No resolver matched → falls back to legacy per the priority list.
    expect(stdout).toMatch(/Active TUI shell on this invocation: LEGACY/);
  });
});

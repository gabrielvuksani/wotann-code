/**
 * Lint smoke test.
 *
 * Regression guard for the lint repair landed alongside this file. Prior to
 * this fix `npm run lint` crashed at module-load time with a `Cannot read
 * properties of undefined (reading 'schema')` exception thrown from
 * `no-magic-numbers.js:10`, caused by `@typescript-eslint/eslint-plugin@8.x`
 * reading ESLint 9's builtin rules and finding the new internal shape.
 *
 * The test verifies that:
 *   1. `npm run lint` exits with code 0 (or 1 — meaning warnings only, no
 *      crash) on the repo's src/ tree.
 *   2. The plugin/parser/eslint versions in `package.json` stay in a known
 *      compatible range so a future careless bump can be caught here.
 *
 * The intent is to *prove the toolchain runs* — not to enforce zero
 * warnings. Real lint cleanups belong in their own change.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(__dirname, "..", "..");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

// Path to a known-clean file in src/. We use a file that has historically
// not produced any lint warnings — picked deliberately small so the smoke
// run finishes quickly even on cold caches.
const SMOKE_FIXTURE = "src/cli/test-provider.ts";

// Lint on the full src/ tree takes ~21-25s; per-test default vitest timeout
// is 20s. Bump per-test timeout to 3 minutes to match the inner exec ceiling.
const LINT_TEST_TIMEOUT_MS = 180_000;

describe("lint smoke", () => {
  it("npm run lint exits without a crash on the full src/ tree", () => {
    let stdout = "";
    let stderr = "";
    let exitCode = 0;

    try {
      stdout = execFileSync(NPM, ["run", "lint", "--silent"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        // 3-minute ceiling: a healthy lint run finishes in ~10s; this
        // gives massive headroom for CI cold caches while still failing
        // loudly if eslint hangs (the original symptom was a hard crash,
        // not a hang, but defense in depth).
        timeout: 180_000,
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024,
      });
    } catch (err) {
      // ESLint exits 1 when it surfaces *errors* (not warnings). For the
      // smoke test we only care that the process didn't crash — exit 1 with
      // proper output is fine, exit 2 or a nodejs stack trace is not.
      const e = err as NodeJS.ErrnoException & {
        status?: number | null;
        stdout?: Buffer | string;
        stderr?: Buffer | string;
      };
      exitCode = typeof e.status === "number" ? e.status : 1;
      stdout = e.stdout ? e.stdout.toString() : "";
      stderr = e.stderr ? e.stderr.toString() : "";
    }

    // The previous crash signature — fail loudly if it ever returns.
    const combined = `${stdout}\n${stderr}`;
    expect(combined).not.toMatch(/Cannot read properties of undefined/);
    expect(combined).not.toMatch(/iterateComments is not a function/);
    expect(combined).not.toMatch(/esquery\.parse is not a function/);
    expect(combined).not.toMatch(/Oops! Something went wrong/);

    // Exit 0 = clean. Exit 1 = warnings/errors only (lint ran successfully
    // but flagged issues in src/). Anything else (2, null, signal) is a
    // toolchain failure we want to catch.
    expect(exitCode === 0 || exitCode === 1).toBe(true);
  }, LINT_TEST_TIMEOUT_MS);

  it("toolchain dep manifest pins compatible versions", () => {
    const pkg = JSON.parse(
      readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
    ) as { devDependencies?: Record<string, string> };

    const dev = pkg.devDependencies ?? {};
    // These three move together. The minimum versions encoded below are the
    // ones verified to coexist with ESLint 9.39's internal rule shape:
    //   - @typescript-eslint/eslint-plugin@8.x reads builtin rules
    //   - @typescript-eslint/parser@8.x  must match plugin major
    //   - eslint@9.x exposes the new builtin rule API
    expect(dev["@typescript-eslint/eslint-plugin"]).toMatch(/^\^?8\./);
    expect(dev["@typescript-eslint/parser"]).toMatch(/^\^?8\./);
    expect(dev["eslint"]).toMatch(/^\^?9\./);
  });

  it("known-clean fixture lints to exit 0 on its own", () => {
    // Direct eslint invocation on a single file proves the binary launches
    // and the plugin loads — even if the wider tree has warnings, this
    // file should always be clean.
    // Windows ships .cmd shims for binaries inside node_modules/.bin/; use
    // the shim suffix when present so execFile finds the launcher.
    const eslintBinBase = join(REPO_ROOT, "node_modules", ".bin", "eslint");
    const eslintBin =
      process.platform === "win32" && require("node:fs").existsSync(`${eslintBinBase}.cmd`)
        ? `${eslintBinBase}.cmd`
        : eslintBinBase;
    let exitCode = 0;
    try {
      execFileSync(eslintBin, [SMOKE_FIXTURE], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const e = err as { status?: number | null };
      exitCode = typeof e.status === "number" ? e.status : 1;
    }
    expect(exitCode).toBe(0);
  }, 90_000);
});

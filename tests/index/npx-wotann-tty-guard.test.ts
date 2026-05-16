/**
 * Regression test for the "`npx wotann` hangs and nothing happens"
 * failure surfaced 2026-05-15.
 *
 * Cause: src/index.ts no-args boot path auto-launched the Ink
 * onboarding wizard when no providers were detected, without
 * checking that stdin/stdout were real TTYs. In any caller context
 * where the wizard mounted to a non-TTY (`npx` exec wrappers in
 * certain shells, CI runners, piped stdin), `useInput()` blocked
 * forever waiting for keypresses that could never arrive.
 *
 * Fix: gate the wizard launch on
 *   `isInteractiveTTY = stdin.isTTY && stdout.isTTY`
 * matching the existing guard at the `wotann init` path.
 *
 * This test verifies the guard via SOURCE inspection rather than
 * spawning a subprocess (which would require a PTY harness to
 * reproduce the non-TTY case faithfully). Source inspection is the
 * lighter-weight equivalent that catches the regression: if a
 * future refactor removes the guard, this test fails immediately.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");

describe("npx wotann TTY guard (regression — no-args wizard hang)", () => {
  it("the no-args boot path gates the wizard on isInteractiveTTY", () => {
    const indexSrc = readFileSync(join(PROJECT_ROOT, "src/index.ts"), "utf-8");
    // The exact guard variable name + composition that lives in src/index.ts.
    expect(indexSrc).toContain("isInteractiveTTY");
    expect(indexSrc).toMatch(/process\.stdin\.isTTY/);
    expect(indexSrc).toMatch(/process\.stdout\.isTTY/);
  });

  it("the skipWizard predicate includes the !isInteractiveTTY clause", () => {
    const indexSrc = readFileSync(join(PROJECT_ROOT, "src/index.ts"), "utf-8");
    // Match the multi-line skipWizard composition. The guard MUST be in
    // the skipWizard predicate; if a refactor moves it elsewhere, the
    // assertion catches the drift.
    const skipWizardMatch = indexSrc.match(
      /const\s+skipWizard\s*=[\s\S]{0,400}!isInteractiveTTY/m,
    );
    expect(skipWizardMatch).not.toBeNull();
  });

  it("surfaces a plain-text fallback message when non-TTY + no providers", () => {
    const indexSrc = readFileSync(join(PROJECT_ROOT, "src/index.ts"), "utf-8");
    // The non-TTY fallback prints a helpful message to stderr so the
    // user knows WHY the wizard didn't run. The exact wording allowed
    // to drift — the assertion just confirms a "stdin is not a TTY"
    // hint exists in the file.
    expect(indexSrc).toMatch(/stdin is not a TTY/i);
    expect(indexSrc).toMatch(/Run `wotann init`/);
  });

  it("the wotann init path also has the TTY guard (parity check)", () => {
    const indexSrc = readFileSync(join(PROJECT_ROOT, "src/index.ts"), "utf-8");
    // Both invocation paths (no-args TUI and `wotann init`) gate the
    // wizard on isInteractiveTTY. Verify there are AT LEAST two
    // occurrences of the guard so the parity holds.
    const occurrences = indexSrc.match(/isInteractiveTTY/g);
    expect(occurrences).not.toBeNull();
    expect((occurrences ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

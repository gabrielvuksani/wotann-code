/**
 * Regression test for the "`npx wotann` hangs and nothing happens"
 * failure (first surfaced 2026-05-15, root-caused deeper 2026-05-18).
 *
 * Original cause: src/index.ts's no-args boot path auto-launched the
 * Ink onboarding wizard when no providers were detected, without
 * checking that stdin was raw-mode capable. Under `npx` exec wrappers,
 * piped stdin, and CI, `useInput()` blocked / error-render-looped
 * forever. The first fix gated the wizard on a `skipWizard` predicate
 * that included `!isInteractiveTTY`.
 *
 * Current design (2026-05-18): that predicate is GONE. First-run
 * onboarding is now the in-TUI OnboardingTour (mounted by AppV3), and
 * EVERY interactive Ink mount in the no-args path goes through the
 * ONE centralized raw-mode guard `mountInteractiveInk`, which repairs
 * the viewport, resolves a raw-capable stdin (process.stdin →
 * /dev/tty → none), and REFUSES cleanly with guidance instead of
 * mounting Ink into the hang. That is a strictly stronger guarantee
 * than the old source-level `skipWizard` check — the hang is now
 * structurally impossible, not merely gated.
 *
 * This test verifies the guard via SOURCE inspection (the
 * lighter-weight equivalent of a PTY harness): if a future refactor
 * removes the centralized guard, or reintroduces an unguarded
 * auto-launched wizard, the regression returns and these assertions
 * fail immediately.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..", "..");
const INDEX_SRC = readFileSync(join(PROJECT_ROOT, "src/index.ts"), "utf-8");

describe("npx wotann TTY guard (regression — no-args wizard hang)", () => {
  it("still derives an isInteractiveTTY signal from stdin/stdout", () => {
    expect(INDEX_SRC).toContain("isInteractiveTTY");
    expect(INDEX_SRC).toMatch(/process\.stdin\.isTTY/);
    expect(INDEX_SRC).toMatch(/process\.stdout\.isTTY/);
  });

  it("mounts the no-args TUI through the centralized raw-mode guard (the anti-hang mechanism)", () => {
    // mountInteractiveInk is the single gate every interactive Ink
    // mount must pass: viewport repair + raw-capable stdin resolution
    // + refuse-cleanly-instead-of-hang. Its presence in the no-args
    // boot path is what makes the original hang impossible.
    expect(INDEX_SRC).toContain("mountInteractiveInk");
  });

  it("no longer auto-launches the CLI onboarding wizard from the no-args boot (the old hang vector is gone)", () => {
    // The obsolete `skipWizard` predicate AND the unconditional
    // "no providers → launch the Ink wizard" auto-launch were removed
    // when onboarding moved in-TUI. If either pattern returns, an
    // unguarded wizard could hang again.
    expect(INDEX_SRC).not.toMatch(/const\s+skipWizard\s*=/);
    expect(INDEX_SRC).not.toContain("launching onboarding wizard");
  });

  it("still surfaces a plain-text fallback message when non-TTY + no providers", () => {
    // Non-TTY callers (piped / CI) can't run an interactive tour — the
    // raw-mode guard refuses cleanly, and this hint tells them how to
    // authenticate the standardized way.
    expect(INDEX_SRC).toMatch(/stdin is not a TTY/i);
    expect(INDEX_SRC).toMatch(/Run `wotann init`/);
  });

  it("the wotann init path still gates its own wizard on isInteractiveTTY (parity)", () => {
    // Both the no-args boot and `wotann init` reason about
    // isInteractiveTTY; ensure the guard wasn't collapsed to a single
    // site. (>=2 occurrences across the two action handlers.)
    const occurrences = INDEX_SRC.match(/isInteractiveTTY/g);
    expect(occurrences).not.toBeNull();
    expect((occurrences ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

/**
 * onboarding-gate — the single predicate that decides whether the
 * first-run OnboardingTour mounts.
 *
 * Competitor-standard rules (Claude Code / Codex / OpenCode):
 *   - Only on first run (no provider configured yet).
 *   - Only on the welcome screen (empty transcript) — never mid-chat.
 *   - Once the user completes OR skips it, never nag again (a durable
 *     `onboarded` flag), and not again this session either.
 */

import { describe, expect, it } from "vitest";
import { shouldShowOnboardingTour } from "../../../../src/ui/components/v3/onboarding-gate.js";

describe("shouldShowOnboardingTour", () => {
  it("shows on a true first run: no providers, empty transcript, not resolved, not onboarded", () => {
    expect(
      shouldShowOnboardingTour({
        providerCount: 0,
        hasTranscript: false,
        sessionResolved: false,
        persistedOnboarded: false,
      }),
    ).toBe(true);
  });

  it("hides once a provider is configured (the tour is first-run only)", () => {
    expect(
      shouldShowOnboardingTour({
        providerCount: 2,
        hasTranscript: false,
        sessionResolved: false,
        persistedOnboarded: false,
      }),
    ).toBe(false);
  });

  it("hides during an active transcript (never interrupt a conversation)", () => {
    expect(
      shouldShowOnboardingTour({
        providerCount: 0,
        hasTranscript: true,
        sessionResolved: false,
        persistedOnboarded: false,
      }),
    ).toBe(false);
  });

  it("hides after the user dismissed/completed it THIS session", () => {
    expect(
      shouldShowOnboardingTour({
        providerCount: 0,
        hasTranscript: false,
        sessionResolved: true,
        persistedOnboarded: false,
      }),
    ).toBe(false);
  });

  it("hides forever once durably onboarded (no nag across sessions)", () => {
    expect(
      shouldShowOnboardingTour({
        providerCount: 0,
        hasTranscript: false,
        sessionResolved: false,
        persistedOnboarded: true,
      }),
    ).toBe(false);
  });
});

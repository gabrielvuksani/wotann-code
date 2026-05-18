/**
 * onboarding-gate — the one predicate deciding whether the first-run
 * OnboardingTour mounts inside AppV3.
 *
 * Keeps the decision pure + unit-testable so AppV3 stays a thin wirer.
 * Competitor-standard behaviour: first-run only, welcome screen only,
 * and never nag again once completed or skipped (durable + session).
 */

export interface OnboardingGateInput {
  /** Configured/available providers. 0 ⇒ genuine first run. */
  readonly providerCount: number;
  /** True once the transcript has any messages (mid-conversation). */
  readonly hasTranscript: boolean;
  /** True once the user completed/dismissed the tour THIS session. */
  readonly sessionResolved: boolean;
  /** True once onboarding was completed/skipped in a PRIOR session. */
  readonly persistedOnboarded: boolean;
}

export function shouldShowOnboardingTour(input: OnboardingGateInput): boolean {
  return (
    input.providerCount === 0 &&
    !input.hasTranscript &&
    !input.sessionResolved &&
    !input.persistedOnboarded
  );
}

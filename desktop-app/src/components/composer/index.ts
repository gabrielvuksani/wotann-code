/**
 * composer — barrel export for the typed ComposerPanel + helpers.
 *
 * Note: the legacy `MultiFileComposer` is still exported separately
 * for routes that haven't migrated; the new typed ComposerPanel
 * lives next to it and uses the typed RPC seam in `lib/rpc/composer.ts`.
 */
export {
  ComposerPanel,
  stepId,
  toggleStep,
  applyPreviewToSteps,
  parsePromptToSteps,
  stepsToEdits,
  __internal__,
  type ComposerStep,
  type StepOutcome,
} from "./ComposerPanel";

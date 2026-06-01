export {
  decideReproductionVerdict,
  type ReproductionVerdict,
  type ClaimedChecks,
  type ObservedChecks,
  type ReproductionInput,
  type ReproductionResult,
} from "./verdict.js";
export {
  checkDiff,
  DEFAULT_PROTECTED_PATTERNS,
  type DiffCheckResult,
  type TestAuthorship,
} from "./diff-checker.js";
export {
  runReplay,
  type ReplayRunner,
  type ReplayCommands,
  type ReplayInput,
} from "./replay-runner.js";
export { buildProofArtifact, type ProofArtifact } from "./proof-artifact.js";
export {
  gateMutation,
  runMutationGate,
  DEFAULT_MUTATION_THRESHOLD,
  type MutationResult,
  type MutationGateResult,
  type MutationRunner,
} from "./mutation-gate.js";
export {
  allowsAutonomousCompletion,
  enforceReproductionVerdict,
  type EnforcementAction,
  type EnforcementDecision,
} from "./enforcement.js";
export {
  reproduceRun,
  type ReproduceInput,
  type ReproduceRunners,
  type ReproduceOutput,
} from "./reproduce.js";
export { buildExecReplayRunner } from "./exec-runner.js";
export {
  prepareVerifierCheckout,
  buildExecGitRunner,
  type GitRunner,
  type PrepareCheckoutInput,
  type VerifierCheckout,
  type CheckoutResult,
} from "./checkout-prep.js";
export {
  reproduceAutonomousRun,
  runWorkspaceReproduction,
  type AutonomousReproduceInput,
  type AutonomousReproduceRunners,
  type AutonomousReproduceOutput,
  type WorkspaceReproduceInput,
} from "./autonomous-gate.js";

import { prepareVerifierCheckout, type GitRunner } from "./checkout-prep.js";
import { reproduceRun, type ReproduceRunners } from "./reproduce.js";
import {
  decideReproductionVerdict,
  type ClaimedChecks,
  type ReproductionResult,
} from "./verdict.js";
import { buildProofArtifact, type ProofArtifact } from "./proof-artifact.js";
import { enforceReproductionVerdict, type EnforcementDecision } from "./enforcement.js";
import type { ReplayRunner, ReplayCommands } from "./replay-runner.js";
import type { MutationRunner } from "./mutation-gate.js";

export interface AutonomousReproduceInput {
  readonly repoDir: string;
  readonly baseRef: string;
  readonly diffText: string;
  readonly changedPaths: readonly string[];
  readonly claimed: ClaimedChecks;
  readonly commands: ReplayCommands;
  /** A fresh, non-existent directory for the verifier-box worktree. */
  readonly worktreeDir: string;
}

export interface AutonomousReproduceRunners {
  readonly git: GitRunner;
  readonly replay: ReplayRunner;
  readonly mutation?: MutationRunner;
}

export interface AutonomousReproduceOutput {
  readonly result: ReproductionResult;
  readonly proof: ProofArtifact;
  readonly enforcement: EnforcementDecision;
}

/**
 * Full production composition: prepare an isolated checkout (the separate trust
 * boundary), reproduce the claimed result inside it, decide enforcement, and
 * ALWAYS clean up the worktree. A failed checkout => infra-error (never an
 * auto-pass — we couldn't verify, so we don't silently allow).
 */
export async function reproduceAutonomousRun(
  input: AutonomousReproduceInput,
  runners: AutonomousReproduceRunners,
): Promise<AutonomousReproduceOutput> {
  const checkout = await prepareVerifierCheckout(
    {
      repoDir: input.repoDir,
      baseRef: input.baseRef,
      diffText: input.diffText,
      worktreeDir: input.worktreeDir,
    },
    runners.git,
  );

  if (!checkout.ok) {
    const result = decideReproductionVerdict({
      claimed: input.claimed,
      observed: { testsPass: null, typecheckPass: null, lintPass: null },
      tampered: false,
      infraError: `checkout:${checkout.error}`,
    });
    const proof = buildProofArtifact(result, input.diffText);
    return { result, proof, enforcement: enforceReproductionVerdict(result.verdict) };
  }

  try {
    const reproRunners: ReproduceRunners = runners.mutation
      ? { replay: runners.replay, mutation: runners.mutation }
      : { replay: runners.replay };
    const { result, proof } = await reproduceRun(
      {
        claimed: input.claimed,
        changedPaths: input.changedPaths,
        checkoutDir: checkout.checkout.checkoutDir,
        commands: input.commands,
        diffText: input.diffText,
        mutationFiles: input.changedPaths,
      },
      reproRunners,
    );
    return { result, proof, enforcement: enforceReproductionVerdict(result.verdict) };
  } finally {
    await checkout.checkout.cleanup();
  }
}

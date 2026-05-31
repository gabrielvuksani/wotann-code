import { checkDiff, type TestAuthorship } from "./diff-checker.js";
import { runReplay, type ReplayRunner, type ReplayCommands } from "./replay-runner.js";
import { runMutationGate, type MutationRunner } from "./mutation-gate.js";
import {
  decideReproductionVerdict,
  type ClaimedChecks,
  type ReproductionResult,
} from "./verdict.js";
import { buildProofArtifact, type ProofArtifact } from "./proof-artifact.js";

export interface ReproduceInput {
  readonly claimed: ClaimedChecks;
  /** Repo-relative POSIX paths the agent's diff touched. */
  readonly changedPaths: readonly string[];
  /** The clean, applied-diff checkout in the verifier box (separate trust boundary). */
  readonly checkoutDir: string;
  readonly commands: ReplayCommands;
  /** The diff text (for the proof artifact's content identity). */
  readonly diffText: string;
  readonly authorship?: TestAuthorship;
  /** Changed source files to mutation-test (Phase-B bonus gate). */
  readonly mutationFiles?: readonly string[];
}

export interface ReproduceRunners {
  readonly replay: ReplayRunner;
  /** Optional — when present and the reproduction is clean, gates weak-tests. */
  readonly mutation?: MutationRunner;
}

export interface ReproduceOutput {
  readonly result: ReproductionResult;
  readonly proof: ProofArtifact;
}

/**
 * Compose the reproduction library into one call: tamper-check the diff, replay
 * the claimed commands in the verifier box (capturing the harness's OWN result),
 * optionally mutation-gate a clean reproduction, decide the verdict, and emit
 * the hash-chained proof artifact. Pure orchestration over injected runners.
 */
export async function reproduceRun(
  input: ReproduceInput,
  runners: ReproduceRunners,
): Promise<ReproduceOutput> {
  const diff = checkDiff(input.changedPaths, undefined, input.authorship);
  const observed = await runReplay(
    { checkoutDir: input.checkoutDir, commands: input.commands },
    runners.replay,
  );

  // The mutation gate is a BONUS downgrade — only meaningful on an otherwise
  // clean reproduction (skip it when we already have tamper or infra-error).
  let weakTests = false;
  if (runners.mutation && !diff.tampered && !observed.infraError) {
    const gate = await runMutationGate(
      input.checkoutDir,
      input.mutationFiles ?? [],
      runners.mutation,
    );
    weakTests = gate.weakTests;
  }

  const result = decideReproductionVerdict({
    claimed: input.claimed,
    observed,
    tampered: diff.tampered,
    weakTests,
    infraError: observed.infraError,
  });
  const proof = buildProofArtifact(result, input.diffText);
  return { result, proof };
}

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
  /** Paths to symlink from repoDir into the worktree (e.g. ["node_modules"]). */
  readonly linkFromRepo?: readonly string[];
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
 * Full production composition: prepare an isolated verifier worktree, reproduce
 * the claimed result inside it, decide enforcement, and ALWAYS clean up the
 * worktree. The current exec runner replays on the same host; container
 * isolation remains deferred hardening. A failed checkout => infra-error (never
 * an auto-pass — we couldn't verify, so we don't silently allow).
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
      ...(input.linkFromRepo ? { linkFromRepo: input.linkFromRepo } : {}),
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

export interface WorkspaceReproduceInput {
  /** The agent's workspace (its uncommitted changes are captured as the diff). */
  readonly cwd: string;
  readonly claimed: ClaimedChecks;
  readonly commands: ReplayCommands;
  /** A fresh, non-existent directory for the verifier-box worktree. */
  readonly worktreeDir: string;
  /** Paths to symlink from the workspace into the worktree (e.g. ["node_modules"]). */
  readonly linkFromRepo?: readonly string[];
}

/**
 * Capture the workspace's git state (HEAD as base + the uncommitted diff) and
 * reproduce. Assumes the agent's changes are UNCOMMITTED (the common autonomous
 * case): HEAD is the base and `git diff` is the agent's work. If the agent
 * committed mid-run, the diff is empty and the clean base is reproduced.
 */
export async function runWorkspaceReproduction(
  input: WorkspaceReproduceInput,
  runners: AutonomousReproduceRunners,
): Promise<AutonomousReproduceOutput> {
  const baseRef = (await runners.git.run(input.cwd, ["rev-parse", "HEAD"])).stdout.trim();
  const diffText = (await runners.git.run(input.cwd, ["diff"])).stdout;
  const changedPaths = (await runners.git.run(input.cwd, ["diff", "--name-only"])).stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  return reproduceAutonomousRun(
    {
      repoDir: input.cwd,
      baseRef,
      diffText,
      changedPaths,
      claimed: input.claimed,
      commands: input.commands,
      worktreeDir: input.worktreeDir,
      ...(input.linkFromRepo ? { linkFromRepo: input.linkFromRepo } : {}),
    },
    runners,
  );
}

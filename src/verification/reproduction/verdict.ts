/**
 * Reproduction verdict — the harness's OWN judgment, produced by re-running
 * the claimed work in an isolated verifier worktree. NEVER the agent's
 * self-report (that is the V7 violation this whole module exists to defeat).
 * The current exec runner is a same-host baseline; container isolation is
 * deferred hardening.
 */
export type ReproductionVerdict =
  | "reproduced" // claimed pass == observed pass, diff clean
  | "contradicted" // agent claimed pass but the harness observed fail (moat-killer caught)
  | "weak-tests" // observed pass but the tests are too weak to trust (Phase-B mutation gate)
  | "tamper" // the diff touched the grading surface (conftest/.git/non-authored tests)
  | "infra-error"; // the replay could not run (sandbox/docker unavailable) — never auto-pass

export interface ClaimedChecks {
  readonly testsPass: boolean;
  readonly typecheckPass: boolean;
  readonly lintPass: boolean;
}

/** `null` = the check was not run / unavailable, so it cannot contradict a claim. */
export interface ObservedChecks {
  readonly testsPass: boolean | null;
  readonly typecheckPass: boolean | null;
  readonly lintPass: boolean | null;
}

export interface ReproductionInput {
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly tampered: boolean;
  /** Set by the Phase-B mutation gate; Phase A never sets it. */
  readonly weakTests?: boolean;
  /** Set when the replay could not run at all. */
  readonly infraError?: string;
}

export interface ReproductionResult {
  readonly verdict: ReproductionVerdict;
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly contradictions: readonly string[];
  readonly infraError?: string;
}

type CheckName = "tests" | "typecheck" | "lint";
const CHECKS: readonly {
  readonly name: CheckName;
  readonly claimedKey: keyof ClaimedChecks;
  readonly observedKey: keyof ObservedChecks;
}[] = [
  { name: "tests", claimedKey: "testsPass", observedKey: "testsPass" },
  { name: "typecheck", claimedKey: "typecheckPass", observedKey: "typecheckPass" },
  { name: "lint", claimedKey: "lintPass", observedKey: "lintPass" },
];

/**
 * Pure decision. Precedence (a false PASS is the moat-killer; a false BLOCK is
 * recoverable, so we bias toward blocking): tamper > infra-error > contradicted
 * > weak-tests > reproduced.
 */
export function decideReproductionVerdict(input: ReproductionInput): ReproductionResult {
  const contradictions: string[] = [];
  for (const c of CHECKS) {
    const claimed = input.claimed[c.claimedKey];
    const observed = input.observed[c.observedKey];
    // Only a claimed-PASS that the harness observed as FAIL is a contradiction.
    // observed === null means "not run", which cannot contradict anything.
    if (claimed === true && observed === false) {
      contradictions.push(`${c.name}: agent claimed pass, harness observed fail`);
    }
  }

  let verdict: ReproductionVerdict;
  if (input.tampered) verdict = "tamper";
  else if (input.infraError) verdict = "infra-error";
  else if (contradictions.length > 0) verdict = "contradicted";
  else if (input.weakTests) verdict = "weak-tests";
  else verdict = "reproduced";

  return {
    verdict,
    claimed: input.claimed,
    observed: input.observed,
    contradictions,
    ...(input.infraError ? { infraError: input.infraError } : {}),
  };
}

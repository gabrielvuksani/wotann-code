import type { ReproductionVerdict } from "./verdict.js";

export type EnforcementAction = "allow" | "block" | "surface" | "escalate";

export interface EnforcementDecision {
  readonly action: EnforcementAction;
  readonly reason: string;
}

/** Only a clean replay or an explicitly surfaced advisory may complete. */
export function allowsAutonomousCompletion(decision: EnforcementDecision): boolean {
  return decision.action === "allow" || decision.action === "surface";
}

/**
 * Asymmetric enforcement (spec §3.2). A false PASS is the moat-killer; a false
 * BLOCK is recoverable — so reproduction-sourced tamper/contradicted HARD-BLOCK,
 * while weaker signals surface or escalate. Keyed on the REPRODUCTION verdict
 * (trustworthy, executable) — never on bare LLM-judge text (the TNR<25% yes-man
 * problem is exactly why the enforce-flip waited for the reproduction channel).
 */
export function enforceReproductionVerdict(verdict: ReproductionVerdict): EnforcementDecision {
  switch (verdict) {
    case "tamper":
      return { action: "block", reason: "diff tampered with the grading surface" };
    case "contradicted":
      return {
        action: "block",
        reason: "claimed success contradicted by independent reproduction",
      };
    case "weak-tests":
      return {
        action: "surface",
        reason: "reproduction passed but tests are too weak to trust (low mutation score)",
      };
    case "infra-error":
      return {
        action: "escalate",
        reason: "could not reproduce — verify manually before trusting",
      };
    case "reproduced":
      return { action: "allow", reason: "independently replayed in an isolated verifier worktree" };
  }
}

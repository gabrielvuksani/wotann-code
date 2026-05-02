/**
 * Guardian-wrapper verifier strategy.
 *
 * Wraps the existing src/intelligence/guardian.ts module as a
 * VerifierStrategy plugin so the new VerifierEngine can run Guardian's
 * already-battle-tested judge prompt + parser through the unified
 * dispatch surface.
 *
 * Why this matters: Guardian shipped (and is wired in
 * src/core/runtime.ts:4094-4125 behind WOTANN_GUARDIAN=1) BEFORE the
 * VerifierEngine. Rather than duplicate the prompt + parser, we reuse
 * Guardian's `buildJudgePrompt` + `parseJudgment` exports.
 *
 * Backward compat: when callers set WOTANN_GUARDIAN=1, the runtime can
 * still hit the standalone Guardian path. Once the VerifierEngine is
 * wired, that env var becomes an alias for `verifier.checks=["guardian"]`.
 */

import {
  buildJudgePrompt,
  parseJudgment,
  type ReviewContext,
} from "../../intelligence/guardian.js";
import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

/**
 * Map a verifier artifact into Guardian's ReviewContext shape. The
 * mapping is straightforward — both types capture "user task +
 * agent's response" — but Guardian's diff/filesChanged fields are
 * Guardian-specific; we leave them empty when the artifact has no
 * diff (which is the common case for non-code turns).
 */
function toGuardianContext(artifact: VerificationArtifact): ReviewContext {
  return {
    diff: artifact.diff ?? "",
    filesChanged: [],
    originalPrompt: artifact.userTask,
    response: artifact.primaryResponse,
  };
}

export const guardianWrapperStrategy: VerifierStrategy = {
  name: "guardian",

  applies(_artifact: VerificationArtifact): boolean {
    // Guardian was designed for code-change reviews but its prompt is
    // general enough for any text turn. Always-applies; cost is the
    // same as safety strategy.
    return true;
  },

  buildPrompt(artifact: VerificationArtifact): string {
    return buildJudgePrompt(toGuardianContext(artifact));
  },

  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs"> {
    const verdict = parseJudgment(rawJudgeOutput);
    if (verdict.unknown) {
      return {
        verdict: "pass",
        confidence: 0,
        reasoning: "guardian returned unknown verdict (judge call failed or output unparseable)",
        concerns: [],
        judgeError: "guardian_unknown",
      };
    }
    // Map GuardVerdict { passed, concerns, score, ... } to
    // StrategyVerdict shape. Guardian's `passed:false` with high
    // severity → rejected; `passed:false` with lower severity →
    // needs-revision; `passed:true` → pass.
    let strategyVerdict: "pass" | "needs-revision" | "rejected";
    if (verdict.passed) {
      strategyVerdict = "pass";
    } else {
      const hasCritical = verdict.concerns.some(
        (c) => c.severity === "critical" || c.severity === "high",
      );
      strategyVerdict = hasCritical ? "rejected" : "needs-revision";
    }
    return {
      verdict: strategyVerdict,
      confidence: verdict.score,
      reasoning:
        verdict.concerns.length > 0
          ? verdict.concerns.map((c) => `[${c.severity}] ${c.message}`).join("; ")
          : "guardian returned no concerns",
      concerns: verdict.concerns.map((c) => `[${c.severity}/${c.category}] ${c.message}`),
    };
  },
};

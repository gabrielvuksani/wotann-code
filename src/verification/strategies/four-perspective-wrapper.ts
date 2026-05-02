/**
 * Four-perspective verifier wrapper strategy.
 *
 * Adapted from src/intelligence/pre-completion-verifier.ts which runs
 * 4 PARALLEL judge calls (implementer/reviewer/tester/user) and
 * synthesizes a unanimous-verdict report. WOTANN's full PreCompletion-
 * Verifier remains available for direct use.
 *
 * THIS WRAPPER squashes the 4 perspectives into a SINGLE judge call
 * to fit the VerifierStrategy contract. The judge is prompted to
 * "wear all 4 hats" and report a per-perspective grade plus a
 * unanimous verdict. Less rigorous than 4 separate calls but cheap
 * enough to run alongside other strategies in parallel.
 *
 * For full 4-call PreCompletionVerifier, callers can directly invoke
 * `new PreCompletionVerifier({ llmQuery }).verify(input)` from
 * src/intelligence/pre-completion-verifier.ts.
 */

import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

const PROMPT_TEMPLATE = `You are a four-perspective reviewer. Internally evaluate the PRIMARY RESPONSE from FOUR perspectives in this order:

  1. IMPLEMENTER — does the code/answer compile, run, and do what was asked?
  2. REVIEWER — is the implementation clean, maintainable, idiomatic?
  3. TESTER — does the response include or imply adequate verification?
       Are edge cases addressed? Are tests likely to pass?
  4. USER — does this solve the original ask? Would the user be happy?

Output ONE JSON object and nothing else. No prose, no markdown, no code fences.

Schema:
  {"verdict":"pass"|"needs-revision"|"rejected",
   "confidence":0.0-1.0,
   "concerns":["[implementer] X", "[reviewer] Y", "[tester] Z", "[user] W"],
   "suggestedRevision":"<unified revision addressing the concerns>"}

Verdict guidance:
  - "pass": all 4 perspectives are satisfied (no major concerns)
  - "needs-revision": 1-2 perspectives flag issues that are fixable in
    a single revise pass
  - "rejected": 3+ perspectives flag major issues; the response should
    be redone

USER TASK: {{userTask}}

PRIMARY RESPONSE: {{primaryResponse}}`;

interface FourPerspectiveJudgeOutput {
  readonly verdict?: string;
  readonly confidence?: number;
  readonly concerns?: readonly string[];
  readonly suggestedRevision?: string;
}

function extractJson(raw: string): FourPerspectiveJudgeOutput | null {
  const stripped = raw.replace(/```(?:json)?\s*\n?/gi, "").replace(/```\s*$/g, "");
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as FourPerspectiveJudgeOutput;
  } catch {
    return null;
  }
}

function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max) + " …[truncated]";
}

export const fourPerspectiveWrapperStrategy: VerifierStrategy = {
  name: "four-perspective",

  applies(_artifact: VerificationArtifact): boolean {
    return true; // Always-applies; the 4 perspectives are universal.
  },

  buildPrompt(artifact: VerificationArtifact): string {
    return PROMPT_TEMPLATE.replace("{{userTask}}", truncate(artifact.userTask, 3000)).replace(
      "{{primaryResponse}}",
      truncate(artifact.primaryResponse, 10000),
    );
  },

  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs"> {
    const parsed = extractJson(rawJudgeOutput);
    if (!parsed) {
      return {
        verdict: "pass",
        confidence: 0,
        reasoning: "four-perspective judge output did not contain a parseable JSON verdict",
        concerns: [],
        judgeError: "json_parse_failed",
      };
    }
    const verdict =
      parsed.verdict === "rejected"
        ? ("rejected" as const)
        : parsed.verdict === "needs-revision"
          ? ("needs-revision" as const)
          : ("pass" as const);
    const confidence = clamp01(typeof parsed.confidence === "number" ? parsed.confidence : 0.5);
    const concerns = Array.isArray(parsed.concerns)
      ? parsed.concerns.filter((c): c is string => typeof c === "string")
      : [];
    return {
      verdict,
      confidence,
      reasoning: concerns.join("; ") || "no four-perspective concerns reported",
      concerns,
      ...(typeof parsed.suggestedRevision === "string" && parsed.suggestedRevision.length > 0
        ? { suggestedRevision: parsed.suggestedRevision }
        : {}),
    };
  },
};

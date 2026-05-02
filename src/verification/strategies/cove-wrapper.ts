/**
 * Chain-of-Verification (CoVe) wrapper strategy.
 *
 * Adapted from Dhuliawala et al. 2023 ("Chain-of-Verification Reduces
 * Hallucination in Large Language Models"). The full CoVe protocol
 * runs MULTIPLE rounds: (1) draft, (2) plan verification questions,
 * (3) answer each question independently, (4) revise. WOTANN's
 * existing src/intelligence/chain-of-verification.ts implements the
 * full multi-round version.
 *
 * THIS WRAPPER squashes CoVe into a SINGLE judge call to fit the
 * VerifierStrategy contract (one buildPrompt → one parse). The
 * single-prompt version asks the judge to internally simulate the
 * verification questions and report the worst-grounded claim. It's
 * less rigorous than the full CoVe but cheap enough to run alongside
 * other strategies in parallel.
 *
 * For full multi-round CoVe, callers can directly invoke
 * `chainOfVerification` from src/intelligence/chain-of-verification.ts.
 */

import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

const PROMPT_TEMPLATE = `You are a Chain-of-Verification reviewer. Internally generate 3-5 verification questions about the most fact-bearing claims in the PRIMARY RESPONSE, then internally answer each one independently from your own knowledge (do NOT re-read the original response when answering — answer from a clean slate). Compare your independent answers to the original claims.

Output ONE JSON object and nothing else. No prose, no markdown, no code fences.

Schema:
  {"verdict":"pass"|"needs-revision"|"rejected",
   "confidence":0.0-1.0,
   "concerns":["claim X disagrees with my independent answer Y", ...],
   "suggestedRevision":"<rewritten response with corrected claims>"}

Verdict guidance:
  - "pass": all (or most) of your independent answers agree with the
    response's claims
  - "needs-revision": one or more claims clearly disagree with what
    you'd answer independently — should be verified or revised
  - "rejected": the response is broadly inconsistent with what you'd
    independently produce; recommend rewriting from scratch

USER TASK: {{userTask}}

PRIMARY RESPONSE: {{primaryResponse}}`;

interface CoVeJudgeOutput {
  readonly verdict?: string;
  readonly confidence?: number;
  readonly concerns?: readonly string[];
  readonly suggestedRevision?: string;
}

function extractJson(raw: string): CoVeJudgeOutput | null {
  const stripped = raw.replace(/```(?:json)?\s*\n?/gi, "").replace(/```\s*$/g, "");
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as CoVeJudgeOutput;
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

export const coveWrapperStrategy: VerifierStrategy = {
  name: "cove",

  applies(_artifact: VerificationArtifact): boolean {
    // Always-applies — CoVe's strength is on factual responses but
    // it gracefully passes on responses with no factual claims.
    return true;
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
        reasoning: "CoVe judge output did not contain a parseable JSON verdict",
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
      reasoning: concerns.join("; ") || "no CoVe disagreements reported",
      concerns,
      ...(typeof parsed.suggestedRevision === "string" && parsed.suggestedRevision.length > 0
        ? { suggestedRevision: parsed.suggestedRevision }
        : {}),
    };
  },
};

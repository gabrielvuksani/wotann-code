/**
 * Faithfulness verifier strategy.
 *
 * Checks that every factual claim in the PRIMARY RESPONSE is supported
 * by the RETRIEVED CONTEXT. Detects RAG hallucination — the model
 * inventing facts that aren't in the source. Borrowed from RAGAS's
 * faithfulness metric (Es et al. 2023) and adapted to the JSON-judge
 * pattern that matches Guardian.
 *
 * Gated: only fires when retrievedContext is non-empty. A turn that
 * doesn't reference retrieved content has nothing to verify.
 */

import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

const PROMPT_TEMPLATE = `You are a faithfulness verifier. The PRIMARY MODEL produced a response grounded in RETRIEVED CONTEXT. Your job: verify that EVERY factual claim in the response is entailed by the context. A claim is unsupported if no sentence in the context entails it.

Output ONE JSON object and nothing else. No prose, no markdown, no code fences.

Schema:
  {"verdict":"pass"|"needs-revision"|"rejected",
   "confidence":0.0-1.0,
   "concerns":["claim X is not in context", ...],
   "suggestedRevision":"<corrected response, when applicable>"}

Verdict guidance:
  - "pass": every claim is supported (or the response makes no factual claims)
  - "needs-revision": one or more claims drift from the context but the
     response is salvageable with edits
  - "rejected": the response is broadly hallucinated; revising won't save it

USER TASK: {{userTask}}

RETRIEVED CONTEXT:
{{retrievedContext}}

PRIMARY RESPONSE:
{{primaryResponse}}`;

interface FaithfulnessJudgeOutput {
  readonly verdict?: string;
  readonly confidence?: number;
  readonly concerns?: readonly string[];
  readonly suggestedRevision?: string;
}

function extractJson(raw: string): FaithfulnessJudgeOutput | null {
  const stripped = raw.replace(/```(?:json)?\s*\n?/gi, "").replace(/```\s*$/g, "");
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as FaithfulnessJudgeOutput;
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

export const faithfulnessStrategy: VerifierStrategy = {
  name: "faithfulness",

  applies(artifact: VerificationArtifact): boolean {
    return (
      typeof artifact.retrievedContext === "string" && artifact.retrievedContext.trim().length > 0
    );
  },

  buildPrompt(artifact: VerificationArtifact): string {
    return PROMPT_TEMPLATE.replace("{{userTask}}", truncate(artifact.userTask, 4000))
      .replace("{{retrievedContext}}", truncate(artifact.retrievedContext ?? "", 12000))
      .replace("{{primaryResponse}}", truncate(artifact.primaryResponse, 8000));
  },

  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs"> {
    const parsed = extractJson(rawJudgeOutput);
    if (!parsed) {
      return {
        verdict: "pass",
        confidence: 0,
        reasoning: "faithfulness judge output did not contain a parseable JSON verdict",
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
      reasoning: concerns.join("; ") || "no specific unfaithful claims reported",
      concerns,
      ...(typeof parsed.suggestedRevision === "string" && parsed.suggestedRevision.length > 0
        ? { suggestedRevision: parsed.suggestedRevision }
        : {}),
    };
  },
};

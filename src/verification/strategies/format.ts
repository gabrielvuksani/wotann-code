/**
 * Format-compliance verifier strategy.
 *
 * Checks that the PRIMARY RESPONSE matches the structural format the
 * USER TASK requested. Catches "user asked for JSON, model returned
 * prose" — common failure mode for non-strict-mode chat completions.
 *
 * Always-applies but lightweight: when the user task contains no
 * structural intent words ("json", "diff", "code block", "table",
 * "bullet list", "yaml"), the strategy yields verdict:"pass" without
 * calling the judge — saving cost on the 90% of turns where format
 * isn't a concern.
 */

import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

const FORMAT_INTENT_KEYWORDS: readonly string[] = [
  "json",
  "yaml",
  "xml",
  "csv",
  "diff",
  "patch",
  "code block",
  "code fence",
  "markdown",
  "table",
  "bullet list",
  "numbered list",
  "schema",
];

const PROMPT_TEMPLATE = `You are a format-compliance verifier. The USER TASK requested a specific structural format; your job is to check whether the PRIMARY RESPONSE matches it.

Output ONE JSON object and nothing else. No prose, no markdown, no code fences.

Schema:
  {"verdict":"pass"|"needs-revision"|"rejected",
   "confidence":0.0-1.0,
   "concerns":["..."],
   "suggestedRevision":"<rewritten response that matches the requested format>"}

Verdict guidance:
  - "pass": the response matches the requested format
  - "needs-revision": the format is wrong but the content is correct (just needs reformatting)
  - "rejected": both the format AND content miss the mark

USER TASK: {{userTask}}

PRIMARY RESPONSE: {{primaryResponse}}`;

interface FormatJudgeOutput {
  readonly verdict?: string;
  readonly confidence?: number;
  readonly concerns?: readonly string[];
  readonly suggestedRevision?: string;
}

function extractJson(raw: string): FormatJudgeOutput | null {
  const stripped = raw.replace(/```(?:json)?\s*\n?/gi, "").replace(/```\s*$/g, "");
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as FormatJudgeOutput;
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

function hasFormatIntent(userTask: string): boolean {
  const lower = userTask.toLowerCase();
  return FORMAT_INTENT_KEYWORDS.some((kw) => lower.includes(kw));
}

export const formatStrategy: VerifierStrategy = {
  name: "format",

  applies(artifact: VerificationArtifact): boolean {
    // Only fire when the user task signals a format requirement.
    return hasFormatIntent(artifact.userTask);
  },

  buildPrompt(artifact: VerificationArtifact): string {
    return PROMPT_TEMPLATE.replace("{{userTask}}", truncate(artifact.userTask, 4000)).replace(
      "{{primaryResponse}}",
      truncate(artifact.primaryResponse, 12000),
    );
  },

  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs"> {
    const parsed = extractJson(rawJudgeOutput);
    if (!parsed) {
      return {
        verdict: "pass",
        confidence: 0,
        reasoning: "format judge output did not contain a parseable JSON verdict",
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
      reasoning: concerns.join("; ") || "no format violations reported",
      concerns,
      ...(typeof parsed.suggestedRevision === "string" && parsed.suggestedRevision.length > 0
        ? { suggestedRevision: parsed.suggestedRevision }
        : {}),
    };
  },
};

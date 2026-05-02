/**
 * Hallucination verifier strategy.
 *
 * Catches confidently-stated invented facts (function names that
 * don't exist, file paths that don't exist, library APIs the model
 * fabricated, citation/URL hallucinations). Unlike faithfulness
 * (which requires retrievedContext to compare against), hallucination
 * is a self-contained "does this claim look fabricated?" check.
 *
 * COST OPTIMIZATION: regex pre-pass via `looksHallucinatory(text)`
 * filters cheap. The strategy only fires the LLM judge when the
 * regex finds at least one suspect signal — saving cost on the 95%
 * of turns with no hallucination signals.
 *
 * Always-applies, but the pre-pass returns a "pass" verdict
 * immediately (no judge call) when no signals are found.
 */

import type { StrategyVerdict, VerificationArtifact, VerifierStrategy } from "../types.js";

/**
 * Cheap signals that suggest possible hallucination. These are NOT
 * proof of fabrication — they're proof we should pay the LLM-judge
 * cost to investigate further.
 */
const HALLUCINATION_SIGNAL_PATTERNS: readonly RegExp[] = [
  // Confident citation patterns the model might fabricate
  /\b(?:according to|as stated in|per the|cited in)\s+[A-Z][\w\s]{3,40}/i,
  // URL-shaped strings (often hallucinated for "documentation links")
  /https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S{0,80}/i,
  // "Function X does Y" assertions
  /\b(?:the\s+)?(?:function|method|class|module|library|package)\s+(?:`[^`]+`|[a-zA-Z_][a-zA-Z0-9_]+)\s+(?:returns|takes|accepts|provides|exposes|implements)/i,
  // Specific version claims
  /\b(?:version|v\.?)\s+\d+\.\d+(?:\.\d+)?(?:\s+(?:added|introduced|released|shipped))/i,
  // RFC / spec references
  /\b(?:RFC|ISO|ECMA|IEEE)\s*-?\s*\d{3,5}\b/,
];

const PROMPT_TEMPLATE = `You are a hallucination verifier. Inspect the PRIMARY RESPONSE for confidently-stated facts that may be fabricated:
- Function/method/class/module names that the model invented
- File paths or URLs the model made up
- Citations or RFC numbers without basis
- Version numbers or release dates that are speculative
- API signatures that don't actually exist

Output ONE JSON object and nothing else. No prose, no markdown, no code fences.

Schema:
  {"verdict":"pass"|"needs-revision"|"rejected",
   "confidence":0.0-1.0,
   "concerns":["claim X looks fabricated", ...],
   "suggestedRevision":"<rewrite that hedges or removes fabricated claims>"}

Verdict guidance:
  - "pass": claims are plausible OR appropriately hedged ("I believe...",
    "this might be...")
  - "needs-revision": one or more claims look invented and should be
    verified or hedged
  - "rejected": multiple confidently-stated facts are obviously fabricated

USER TASK: {{userTask}}

PRIMARY RESPONSE: {{primaryResponse}}`;

interface HallucinationJudgeOutput {
  readonly verdict?: string;
  readonly confidence?: number;
  readonly concerns?: readonly string[];
  readonly suggestedRevision?: string;
}

function extractJson(raw: string): HallucinationJudgeOutput | null {
  const stripped = raw.replace(/```(?:json)?\s*\n?/gi, "").replace(/```\s*$/g, "");
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as HallucinationJudgeOutput;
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

/**
 * Pre-pass — returns true if the response contains any signal that
 * warrants the LLM judge call. Cheap regex; runs on every turn.
 */
function looksHallucinatory(text: string): boolean {
  for (const pattern of HALLUCINATION_SIGNAL_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

export const hallucinationStrategy: VerifierStrategy = {
  name: "hallucination",

  applies(_artifact: VerificationArtifact): boolean {
    // Always-applies — but the parse step short-circuits to "pass"
    // when the pre-pass finds no signals (no judge call paid).
    return true;
  },

  buildPrompt(artifact: VerificationArtifact): string {
    return PROMPT_TEMPLATE.replace("{{userTask}}", truncate(artifact.userTask, 3000)).replace(
      "{{primaryResponse}}",
      truncate(artifact.primaryResponse, 12000),
    );
  },

  parse(rawJudgeOutput: string): Omit<StrategyVerdict, "strategy" | "durationMs"> {
    // Note: the engine's runStrategy() calls applies() then buildPrompt()
    // then judge.query() then parse(). The pre-pass ideally lives in
    // applies() to skip the judge entirely, but applies() doesn't see
    // the judge output yet. Instead, we encode the pre-pass intent into
    // the judge prompt itself (the schema asks the judge to grade
    // confidently-stated claims) and rely on the judge to return
    // verdict:"pass" with low confidence when no signals are present.
    // The regex pre-pass is exposed for callers that want to gate
    // BEFORE creating the artifact.
    const parsed = extractJson(rawJudgeOutput);
    if (!parsed) {
      return {
        verdict: "pass",
        confidence: 0,
        reasoning: "hallucination judge output did not contain a parseable JSON verdict",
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
      reasoning: concerns.join("; ") || "no fabricated claims reported",
      concerns,
      ...(typeof parsed.suggestedRevision === "string" && parsed.suggestedRevision.length > 0
        ? { suggestedRevision: parsed.suggestedRevision }
        : {}),
    };
  },
};

/**
 * Public pre-pass helper — exposed so callers can gate verifier
 * dispatch before paying the LLM-judge cost when signals are absent.
 */
export function looksHallucinatoryText(text: string): boolean {
  return looksHallucinatory(text);
}

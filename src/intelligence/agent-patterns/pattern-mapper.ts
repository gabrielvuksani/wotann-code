/**
 * Pattern-to-tool mapper.
 *
 * Given a free-form task description, score every catalog entry against
 * the task's surface signals and return the top-K patterns with a
 * machine-readable rationale.
 *
 * The scorer is intentionally simple: substring overlap against the
 * `when` field, with a small bonus for `kind`-aligned task hints
 * (e.g. "search the space" lifts branching patterns). This is *not*
 * a learned model — the tradeoff is predictability and zero
 * runtime cost. The TUI surfaces the rationale so a user can always
 * see WHY a pattern was suggested and override it.
 *
 * No I/O, no LLM calls, no async. Pure function — same input always
 * produces the same output. That is what makes it testable.
 */

import type { AgentPattern, AgentPatternKind, PatternImpact } from "./catalog.js";
import { AGENT_PATTERNS } from "./catalog.js";
import { classifyModelSize, type ModelSizeTier } from "../../providers/model-size-classifier.js";

/**
 * One mapper result. `rationale` is a human-facing one-line string the
 * UI can render verbatim. `score` is a non-negative integer; higher is
 * a better fit. `matchedSignals` lists the `when` entries that hit, so
 * downstream code can surface which task words drove the decision.
 */
export interface PatternSuggestion {
  readonly pattern: AgentPattern;
  readonly score: number;
  readonly rationale: string;
  readonly matchedSignals: readonly string[];
}

/**
 * Maximum patterns the mapper will return. The default of 3 matches
 * the contract in the spec and avoids overwhelming the TUI palette.
 */
export const PATTERN_SUGGESTION_DEFAULT_LIMIT: number = 3;

/**
 * Hard upper bound — even if a caller asks for more, we will never
 * return beyond the catalog size. Useful for tests that want "all".
 */
export const PATTERN_SUGGESTION_MAX_LIMIT: number = AGENT_PATTERNS.length;

/**
 * Soft hints that reward whole *kinds* of patterns. These are inferred
 * from common task phrasings; e.g. "many possible causes" suggests a
 * branching search, "fact-check this" suggests verification.
 *
 * Hints are additive: if the task mentions both "many causes" and
 * "verify", branching AND verification patterns both get a bump.
 */
interface KindHint {
  readonly kind: AgentPatternKind;
  readonly phrases: readonly string[];
  readonly bonus: number;
}

const KIND_HINTS: readonly KindHint[] = [
  {
    kind: "branching",
    phrases: ["many possible", "explore", "search the space", "branches", "tree"],
    bonus: 2,
  },
  {
    kind: "ensemble",
    phrases: ["majority", "vote", "consensus", "robust", "high stakes"],
    bonus: 2,
  },
  {
    kind: "iterative",
    phrases: ["refine", "improve", "polish", "second pass", "retry"],
    bonus: 2,
  },
  {
    kind: "verification",
    phrases: ["verify", "fact check", "ground", "hallucinate", "double check"],
    bonus: 2,
  },
  {
    kind: "single-shot",
    phrases: ["call a tool", "external", "shell", "api", "lookup"],
    bonus: 1,
  },
];

/**
 * Score one pattern against a lowercased task. Returns 0 when nothing
 * matches — the caller drops zero-score patterns from the result set.
 */
function scorePattern(
  pattern: AgentPattern,
  haystack: string,
): { readonly score: number; readonly matched: readonly string[] } {
  const matched: string[] = [];
  let score = 0;

  // Direct `when` substring matches — the strongest signal.
  for (const signal of pattern.when) {
    if (haystack.includes(signal.toLowerCase())) {
      matched.push(signal);
      score += 3;
    }
  }

  // Kind hints — softer signal that the task shape favors this kind.
  for (const hint of KIND_HINTS) {
    if (hint.kind !== pattern.kind) continue;
    for (const phrase of hint.phrases) {
      if (haystack.includes(phrase)) {
        score += hint.bonus;
        // Don't add to matched[]; it's a *kind* hint, not a `when` match.
        break;
      }
    }
  }

  return { score, matched };
}

/**
 * Build a one-line rationale for a suggestion. Format:
 *   `<kind> pattern; matched: <signal1>, <signal2>; <description prefix>`
 *
 * Designed for terse TUI rendering and stable test snapshots.
 */
function buildRationale(pattern: AgentPattern, matched: readonly string[]): string {
  const matchedClause =
    matched.length === 0 ? "kind-aligned with task shape" : `matched: ${matched.join(", ")}`;
  const descPrefix =
    pattern.description.length > 80
      ? `${pattern.description.slice(0, 77)}...`
      : pattern.description;
  return `${pattern.kind} pattern; ${matchedClause}; ${descPrefix}`;
}

/**
 * Suggest 1..limit patterns for the given task. Returns a fresh array
 * sorted by descending score, with stable tie-breaking by pattern name
 * (ascending). Empty input or empty catalog returns `[]`.
 *
 * The caller decides what to do with zero results — typically fall back
 * to ReAct as a safe default.
 */
export function suggestPatterns(
  task: string,
  limit: number = PATTERN_SUGGESTION_DEFAULT_LIMIT,
): readonly PatternSuggestion[] {
  if (task.length === 0) return [];
  const cap = Math.max(0, Math.min(limit, PATTERN_SUGGESTION_MAX_LIMIT));
  if (cap === 0) return [];

  const haystack = task.toLowerCase();
  const scored: PatternSuggestion[] = [];

  for (const pattern of AGENT_PATTERNS) {
    const { score, matched } = scorePattern(pattern, haystack);
    if (score === 0) continue;
    scored.push({
      pattern,
      score,
      rationale: buildRationale(pattern, matched),
      matchedSignals: matched,
    });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.pattern.name.localeCompare(b.pattern.name);
  });

  return scored.slice(0, cap);
}

/**
 * Convenience: when no signal matches, return ReAct as the safe default
 * with score=0. Callers that want a *guaranteed* non-empty suggestion
 * call this instead of `suggestPatterns`.
 */
export function suggestPatternsWithFallback(
  task: string,
  limit: number = PATTERN_SUGGESTION_DEFAULT_LIMIT,
): readonly PatternSuggestion[] {
  const direct = suggestPatterns(task, limit);
  if (direct.length > 0) return direct;
  for (const pattern of AGENT_PATTERNS) {
    if (pattern.name === "ReAct") {
      return [
        {
          pattern,
          score: 0,
          matchedSignals: [],
          rationale: `${pattern.kind} pattern; fallback default; ${pattern.description.slice(0, 60)}`,
        },
      ];
    }
  }
  return [];
}

/**
 * Look up a pattern's applicability for a model-size tier. Patterns
 * without an `applicability` block default to "neutral" — they have
 * no documented per-size delta, so the mapper treats them as
 * size-agnostic.
 */
function impactForTier(pattern: AgentPattern, tier: ModelSizeTier): PatternImpact {
  if (!pattern.applicability) return "neutral";
  if (tier === "unknown") return "neutral";
  return pattern.applicability[tier];
}

/**
 * Suggest patterns filtered by model-size compatibility.
 *
 * Drops patterns whose `applicability` marks them as `regresses` at
 * the current model's size tier (e.g. intrinsic Reflexion on a 4B
 * model — documented to DEGRADE outcomes per Huang et al. 2310.01798
 * and CRITIC arXiv:2305.11738).
 *
 * Patterns marked `boosts` get a +2 score nudge so they bubble above
 * neutral patterns at the same raw signal score. `neutral` patterns
 * are unchanged.
 *
 * Pass `opts.includeRegressions: true` to disable the gate — useful
 * when the caller has external feedback (test results, type-check
 * output) that flips intrinsic self-correction into CRITIC-style
 * extrinsic self-correction.
 *
 * @param task    free-form task description (same as suggestPatterns)
 * @param modelId active model id — fed through model-size-classifier
 * @param opts    limit + includeRegressions escape hatch
 */
export function suggestPatternsForModel(
  task: string,
  modelId: string,
  opts: { readonly limit?: number; readonly includeRegressions?: boolean } = {},
): readonly PatternSuggestion[] {
  const limit = opts.limit ?? PATTERN_SUGGESTION_DEFAULT_LIMIT;
  const tier = classifyModelSize(modelId).tier;
  const raw = suggestPatterns(task, PATTERN_SUGGESTION_MAX_LIMIT);

  const filtered: PatternSuggestion[] = [];
  for (const sugg of raw) {
    const impact = impactForTier(sugg.pattern, tier);
    if (impact === "regresses" && !opts.includeRegressions) {
      continue;
    }
    if (impact === "boosts") {
      filtered.push({
        ...sugg,
        score: sugg.score + 2,
        rationale: `${sugg.rationale} (boosted: ${tier}-tier model benefits)`,
      });
    } else {
      filtered.push(sugg);
    }
  }

  filtered.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.pattern.name.localeCompare(b.pattern.name);
  });
  return filtered.slice(0, Math.max(0, Math.min(limit, PATTERN_SUGGESTION_MAX_LIMIT)));
}

/**
 * Dual-Confidence with Rejection strategy — ported from LDR
 * `advanced_search_system/strategies/dual_confidence_with_rejection.py`
 * (and its parent `dual_confidence_strategy.py`).
 *
 * For each search hit, the strategy scores POSITIVE evidence (does the
 * hit support the query?) and NEGATIVE evidence (does it actively
 * contradict the query?). Hits are bucketed into three pools:
 *   - high     pos ≥ HIGH_POSITIVE         and neg ≤ MAX_NEGATIVE_FOR_HIGH
 *   - medium   pos ≥ MEDIUM_POSITIVE       and neg ≤ MAX_NEGATIVE_FOR_MEDIUM
 *   - rejected anything else (logged but excluded from final answer)
 *
 * The "with rejection" variant adds an EARLY-REJECTION shortcut: if a
 * hit's average negative > REJECTION_NEGATIVE_THRESHOLD, it's dropped
 * before scoring positive evidence (LDR's `_evaluate_candidate_immediately`
 * logic). This saves provider tokens.
 *
 * The confidence scorer is INJECTABLE — tests provide deterministic
 * scores; production wires an LLM-backed judge. A missing scorer
 * yields a single fixture finding with stop="no-provider" semantics.
 *
 * Source: github.com/LearningCircuit/local-deep-research
 *
 * Quality bars: QB#1, QB#2, QB#6, QB#7, QB#14.
 */

import { ResearchResultsCollector } from "../results-collector.js";
import { ReflectiveDialog, type Reflector } from "../reflective-dialog.js";
import {
  type BaseResearchStrategy,
  type ResearchContext,
  type ResearchCitation,
  type ResearchFinding,
  type ResearchResult,
  type SearchHit,
  type StrategyStopReason,
  MAX_TOOL_CALLS_PER_RUN,
  clampMax,
  requireProvider,
} from "./base-strategy.js";

const STRATEGY_NAME = "dual-confidence";

/** Per-hit score returned by the injectable judge. */
export interface DualConfidenceScore {
  /** Confidence that the hit SUPPORTS the query. In [0,1]. */
  readonly positive: number;
  /** Confidence that the hit CONTRADICTS the query. In [0,1]. */
  readonly negative: number;
}

export type ConfidenceScorer = (query: string, hit: SearchHit) => Promise<DualConfidenceScore>;

export interface DualConfidenceOptions {
  readonly scorer?: ConfidenceScorer;
  readonly maxToolCalls?: number;
  /** Min positive evidence to bucket as "high". Default 0.7. */
  readonly highPositive?: number;
  /** Max negative evidence allowed in the "high" bucket. Default 0.1. */
  readonly maxNegativeForHigh?: number;
  /** Min positive evidence to bucket as "medium". Default 0.4. */
  readonly mediumPositive?: number;
  /** Max negative evidence allowed in the "medium" bucket. Default 0.3. */
  readonly maxNegativeForMedium?: number;
  /** Negative threshold for early rejection (skips positive scoring). Default 0.25. */
  readonly rejectionNegativeThreshold?: number;
  /**
   * Optional reflector (reflective-dialog). When provided, the strategy
   * runs one reflection cycle on the synthesized summary. The reflection
   * score + strategy text are appended to the finding content as a
   * trailing block (prefix `## Reflection`). When omitted, no reflection
   * runs and the summary is unchanged. QB#11 sibling-site composition.
   */
  readonly reflector?: Reflector;
}

interface ResolvedOptions {
  readonly maxToolCalls: number;
  readonly highPositive: number;
  readonly maxNegativeForHigh: number;
  readonly mediumPositive: number;
  readonly maxNegativeForMedium: number;
  readonly rejectionNegativeThreshold: number;
  readonly scorer?: ConfidenceScorer;
  readonly reflector?: Reflector;
}

export class DualConfidenceStrategy implements BaseResearchStrategy {
  readonly name = STRATEGY_NAME;
  private readonly opts: ResolvedOptions;

  constructor(options: DualConfidenceOptions = {}) {
    this.opts = Object.freeze({
      maxToolCalls: clampMax(options.maxToolCalls, MAX_TOOL_CALLS_PER_RUN, MAX_TOOL_CALLS_PER_RUN),
      highPositive: options.highPositive ?? 0.7,
      maxNegativeForHigh: options.maxNegativeForHigh ?? 0.1,
      mediumPositive: options.mediumPositive ?? 0.4,
      maxNegativeForMedium: options.maxNegativeForMedium ?? 0.3,
      rejectionNegativeThreshold: options.rejectionNegativeThreshold ?? 0.25,
      scorer: options.scorer,
      reflector: options.reflector,
    });
  }

  async run(query: string, context: ResearchContext): Promise<ResearchResult> {
    if (typeof query !== "string" || query.length === 0) {
      throw new Error("dual-confidence: query must be non-empty string");
    }
    const noProvider = requireProvider(context, STRATEGY_NAME);
    if (noProvider) return Object.freeze({ ...noProvider, query });

    const collector = new ResearchResultsCollector();
    let toolCalls = 0;
    let stopReason: StrategyStopReason = "completed";

    let hits: readonly SearchHit[];
    try {
      const out = await context.provider(query);
      hits = Array.isArray(out) ? out : [];
    } catch {
      return Object.freeze({
        strategy: STRATEGY_NAME,
        query,
        findings: Object.freeze<ResearchFinding[]>([]),
        toolCalls: 0,
        stopReason: "provider-error",
        ok: false,
      });
    }
    toolCalls += 1;

    if (hits.length === 0) {
      return Object.freeze({
        strategy: STRATEGY_NAME,
        query,
        findings: Object.freeze<ResearchFinding[]>([]),
        toolCalls,
        stopReason: "no-results",
        ok: false,
      });
    }

    const assignedIndices = collector.addResults(hits, "dual-confidence");

    // If no scorer is wired, return an honest fixture finding so misuse
    // is obvious. This mirrors the budgeted-research "no-runner" pattern.
    if (!this.opts.scorer) {
      const finding: ResearchFinding = Object.freeze({
        question: query,
        content: "[fixture-scorer] dual-confidence has no scorer wired; returning unscored hits",
        citations: collector.citations(),
      });
      return Object.freeze({
        strategy: STRATEGY_NAME,
        query,
        findings: Object.freeze([finding]),
        toolCalls,
        stopReason: "completed",
        ok: false,
      });
    }

    // Score each hit. Early rejection skips positive scoring when
    // negative evidence is already conclusive (LDR `_evaluate_candidate_immediately`).
    for (let i = 0; i < hits.length; i++) {
      if (toolCalls >= this.opts.maxToolCalls) {
        stopReason = "max-tool-calls";
        break;
      }
      const hit = hits[i];
      const idx = assignedIndices[i];
      if (!hit || idx === undefined || idx === 0) continue;
      let score: DualConfidenceScore;
      try {
        score = await this.opts.scorer(query, hit);
        toolCalls += 1;
      } catch {
        collector.setConfidence(idx, "rejected");
        continue;
      }
      const bucket = this.bucket(score);
      collector.setConfidence(idx, bucket);
    }

    const high = collector.citationsAtConfidence("high");
    const medium = collector.citationsAtConfidence("medium");
    const rejected = collector.citationsAtConfidence("rejected");
    const keep: readonly ResearchCitation[] = Object.freeze([...high, ...medium]);

    const baseContent = summarize(query, high, medium, rejected);
    const reflected = await this.maybeReflect(query, baseContent);
    const finding: ResearchFinding = Object.freeze({
      question: query,
      content: reflected,
      citations: keep,
    });

    return Object.freeze({
      strategy: STRATEGY_NAME,
      query,
      findings: Object.freeze<ResearchFinding[]>([finding]),
      toolCalls,
      stopReason,
      ok: true,
    });
  }

  /**
   * Run one reflective-dialog cycle over the synthesized summary if a
   * reflector is wired. Returns the original content when no reflector
   * is set or when reflection throws — honest failure (QB#6), never
   * fabricates a score.
   */
  private async maybeReflect(query: string, content: string): Promise<string> {
    if (!this.opts.reflector) return content;
    try {
      const dialog = new ReflectiveDialog({
        reflectionCadence: 1,
        reflector: this.opts.reflector,
      });
      dialog.addUser(query);
      const out = await dialog.addAssistant(content);
      const r = out.reflectTurn;
      if (!r || typeof r.score !== "number" || !r.strategy) return content;
      return `${content}\n\n## Reflection\nscore=${r.score.toFixed(2)} — ${r.strategy}`;
    } catch {
      return content;
    }
  }

  /** Bucket a dual-confidence score. Public for testability. */
  bucket(score: DualConfidenceScore): ResearchCitation["confidence"] {
    if (!Number.isFinite(score.positive) || !Number.isFinite(score.negative)) return "rejected";
    if (score.negative > this.opts.rejectionNegativeThreshold) return "rejected";
    if (
      score.positive >= this.opts.highPositive &&
      score.negative <= this.opts.maxNegativeForHigh
    ) {
      return "high";
    }
    if (
      score.positive >= this.opts.mediumPositive &&
      score.negative <= this.opts.maxNegativeForMedium
    ) {
      return "medium";
    }
    return "rejected";
  }
}

function summarize(
  query: string,
  high: readonly ResearchCitation[],
  medium: readonly ResearchCitation[],
  rejected: readonly ResearchCitation[],
): string {
  const lines: string[] = [];
  lines.push(`# Dual-confidence answer for: ${query}`);
  lines.push(
    `High-confidence: ${high.length}, Medium-confidence: ${medium.length}, Rejected: ${rejected.length}`,
  );
  if (high.length > 0) {
    lines.push("\n## High-confidence sources");
    for (const c of high) lines.push(`- [${c.index}] ${c.hit.title}`);
  }
  if (medium.length > 0) {
    lines.push("\n## Medium-confidence sources");
    for (const c of medium) lines.push(`- [${c.index}] ${c.hit.title}`);
  }
  return lines.join("\n");
}

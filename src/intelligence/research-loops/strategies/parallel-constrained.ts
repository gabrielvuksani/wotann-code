/**
 * Parallel Constrained strategy — ported from LDR
 * `advanced_search_system/strategies/parallel_constrained_strategy.py`.
 *
 * Launches up to MAX_CONCURRENCY parallel branches over a list of
 * query "constraint slots". Each branch runs one search and reports
 * its cost (in tool calls) back to a shared budget. As soon as the
 * budget is exhausted, in-flight branches are allowed to finish but
 * no new branches are started.
 *
 * LDR's Python version classifies constraints as hard/soft and walks
 * three strictness phases (strict → relaxed → individual). The TS
 * port keeps the same idea: caller provides ordered "slots", and the
 * strategy spends its budget greedily, never exceeding the global
 * tool-call cap.
 *
 * The provider is INJECTABLE. Tests use a stub that consumes a fixed
 * cost per call and exercises budget exhaustion deterministically.
 *
 * Source: github.com/LearningCircuit/local-deep-research
 *
 * Quality bars: QB#1, QB#2, QB#6, QB#7, QB#14.
 */

import { ResearchResultsCollector } from "../results-collector.js";
import {
  type BaseResearchStrategy,
  type ResearchContext,
  type ResearchFinding,
  type ResearchResult,
  type SearchHit,
  type StrategyStopReason,
  MAX_SUBAGENT_WORKERS,
  MAX_TOOL_CALLS_PER_RUN,
  clampMax,
  requireProvider,
} from "./base-strategy.js";

const STRATEGY_NAME = "parallel-constrained";

export interface ConstraintSlot {
  readonly query: string;
  /** Cost in tool calls. Default 1. */
  readonly cost?: number;
}

export interface ParallelConstrainedOptions {
  readonly slots: readonly ConstraintSlot[];
  readonly maxToolCalls?: number;
  /** Maximum concurrent branches. ≤ MAX_SUBAGENT_WORKERS. */
  readonly maxConcurrency?: number;
}

interface ResolvedOptions {
  readonly slots: readonly ConstraintSlot[];
  readonly maxToolCalls: number;
  readonly maxConcurrency: number;
}

export class ParallelConstrainedStrategy implements BaseResearchStrategy {
  readonly name = STRATEGY_NAME;
  private readonly opts: ResolvedOptions;

  constructor(options: ParallelConstrainedOptions) {
    if (!Array.isArray(options.slots) || options.slots.length === 0) {
      throw new Error("parallel-constrained: at least one slot is required");
    }
    this.opts = Object.freeze({
      slots: Object.freeze(options.slots.slice()),
      maxToolCalls: clampMax(options.maxToolCalls, MAX_TOOL_CALLS_PER_RUN, MAX_TOOL_CALLS_PER_RUN),
      maxConcurrency: clampMax(options.maxConcurrency, MAX_SUBAGENT_WORKERS, MAX_SUBAGENT_WORKERS),
    });
  }

  async run(query: string, context: ResearchContext): Promise<ResearchResult> {
    if (typeof query !== "string" || query.length === 0) {
      throw new Error("parallel-constrained: query must be non-empty string");
    }
    const noProvider = requireProvider(context, STRATEGY_NAME);
    if (noProvider) return Object.freeze({ ...noProvider, query });

    const collector = new ResearchResultsCollector();
    let toolCalls = 0;
    let stopReason: StrategyStopReason = "completed";
    const findings: ResearchFinding[] = [];

    // Walk slots in waves of maxConcurrency. Each branch's cost is
    // committed BEFORE the call; if the wave would exceed the budget,
    // trim it.
    let cursor = 0;
    let providerErrored = false;
    while (cursor < this.opts.slots.length && toolCalls < this.opts.maxToolCalls) {
      const wave: ConstraintSlot[] = [];
      let waveCost = 0;
      while (
        cursor < this.opts.slots.length &&
        wave.length < this.opts.maxConcurrency &&
        toolCalls + waveCost + (this.opts.slots[cursor]?.cost ?? 1) <= this.opts.maxToolCalls
      ) {
        const slot = this.opts.slots[cursor];
        if (!slot) break;
        wave.push(slot);
        waveCost += slot.cost ?? 1;
        cursor += 1;
      }
      if (wave.length === 0) {
        // Next slot is too expensive for the remaining budget.
        stopReason = "max-tool-calls";
        break;
      }
      const results = await Promise.all(
        wave.map(async (slot) => {
          try {
            const out = await context.provider(slot.query);
            const hits = Array.isArray(out) ? out : [];
            return { slot, hits, errored: false };
          } catch {
            return { slot, hits: [] as readonly SearchHit[], errored: true };
          }
        }),
      );
      toolCalls += waveCost;
      for (const r of results) {
        if (r.errored) {
          providerErrored = true;
          findings.push(
            Object.freeze({
              question: r.slot.query,
              content: `[provider-error] ${r.slot.query}`,
              citations: Object.freeze([]),
            }),
          );
          continue;
        }
        const before = collector.size();
        collector.addResults(r.hits, "parallel");
        const newCitations = collector.citations().slice(before);
        findings.push(
          Object.freeze({
            question: r.slot.query,
            content: summarizeHits(r.slot.query, r.hits),
            citations: Object.freeze(newCitations),
          }),
        );
      }
      if (toolCalls >= this.opts.maxToolCalls && cursor < this.opts.slots.length) {
        stopReason = "max-tool-calls";
        break;
      }
    }

    if (
      toolCalls >= this.opts.maxToolCalls &&
      cursor < this.opts.slots.length &&
      stopReason === "completed"
    ) {
      stopReason = "max-tool-calls";
    }

    return Object.freeze({
      strategy: STRATEGY_NAME,
      query,
      findings: Object.freeze<ResearchFinding[]>(findings),
      toolCalls,
      stopReason,
      ok: !providerErrored,
    });
  }
}

function summarizeHits(query: string, hits: readonly SearchHit[]): string {
  if (hits.length === 0) return `No results for: ${query}`;
  const lines: string[] = [`### ${query}`];
  for (const h of hits.slice(0, 8)) lines.push(`- ${h.title}: ${h.snippet}`);
  return lines.join("\n");
}

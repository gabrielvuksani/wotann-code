/**
 * ResearchResultsCollector — ported from LDR's `SearchResultsCollector`
 * in `langgraph_agent_strategy.py`.
 *
 * Centralized, monotonic-citation-index pool that strategies share
 * with their subagents. Indices are 1-based and never duplicated
 * within a single collector instance.
 *
 * Concurrency model:
 *   JavaScript is single-threaded, but `Promise.all(...)` can
 *   interleave `await` points. We never await INSIDE the mutation
 *   region — `addResults` is fully synchronous, so the index counter
 *   is unambiguously monotonic even when many subagents `addResults`
 *   inside `Promise.all`. A simple in-process counter is sufficient;
 *   no real mutex is required for correctness.
 *
 * The collector also dedupes by URL: a hit whose URL has already been
 * indexed reuses the existing index instead of allocating a new one.
 * This matches LDR's `find_by_url` semantics and keeps citations
 * stable when the same source appears in multiple subagent results.
 *
 * Source: github.com/LearningCircuit/local-deep-research
 *
 * Quality bars:
 *   QB #1  immutable — `citations()` returns a fresh frozen slice
 *   QB #7  per-call state — each collector owns its own counter
 *   QB #14 verification — covered in results-collector.test.ts
 */

import type { SearchHit, ResearchCitation } from "./strategies/base-strategy.js";

export interface CollectorSnapshot {
  readonly citations: readonly ResearchCitation[];
  readonly size: number;
}

export class ResearchResultsCollector {
  private _citations: ResearchCitation[];
  /** url → 1-based citation index (for dedup). */
  private readonly _byUrl: Map<string, number>;

  constructor() {
    this._citations = [];
    this._byUrl = new Map();
  }

  /**
   * Add a batch of search results and return the monotonic 1-based
   * indices assigned to each. Order matches the input order. Hits
   * with a URL that's already been indexed reuse the existing index.
   *
   * This entire method is synchronous so the index counter is safe
   * across interleaved `await`s in caller code.
   */
  addResults(results: readonly SearchHit[], sourceId: string): readonly number[] {
    if (results.length === 0) return Object.freeze<number[]>([]);
    const assigned: number[] = [];
    for (const raw of results) {
      if (!isPlainHit(raw)) {
        // Skip malformed entries but still preserve positional length
        // so the caller's array indices line up. Use 0 as a sentinel.
        assigned.push(0);
        continue;
      }
      const url = raw.url;
      const existing = url ? this._byUrl.get(url) : undefined;
      if (existing !== undefined) {
        assigned.push(existing);
        continue;
      }
      const index = this._citations.length + 1;
      const citation: ResearchCitation = Object.freeze({
        index,
        hit: Object.freeze({
          title: raw.title,
          url: raw.url,
          snippet: raw.snippet,
          sourceEngine: raw.sourceEngine ?? sourceId,
        }),
        confidence: "high" as const,
      });
      this._citations.push(citation);
      if (url) this._byUrl.set(url, index);
      assigned.push(index);
    }
    return Object.freeze(assigned);
  }

  /**
   * Mutate a citation's confidence label. Used by dual-confidence to
   * downgrade results without re-indexing them. Returns true if the
   * label was updated, false if the index was unknown.
   *
   * Immutability: we build a new frozen Citation and replace the slot.
   */
  setConfidence(index: number, confidence: ResearchCitation["confidence"]): boolean {
    const slot = index - 1;
    if (slot < 0 || slot >= this._citations.length) return false;
    const existing = this._citations[slot];
    if (!existing) return false;
    this._citations[slot] = Object.freeze({
      index: existing.index,
      hit: existing.hit,
      confidence,
    });
    return true;
  }

  citations(): readonly ResearchCitation[] {
    return Object.freeze(this._citations.slice());
  }

  citationsAtConfidence(level: ResearchCitation["confidence"]): readonly ResearchCitation[] {
    return Object.freeze(this._citations.filter((c) => c.confidence === level));
  }

  size(): number {
    return this._citations.length;
  }

  clear(): void {
    this._citations = [];
    this._byUrl.clear();
  }

  snapshot(): CollectorSnapshot {
    return Object.freeze({
      citations: this.citations(),
      size: this.size(),
    });
  }
}

// ── Helpers ─────────────────────────────────────────────────────────

function isPlainHit(hit: unknown): hit is SearchHit {
  if (typeof hit !== "object" || hit === null) return false;
  const h = hit as Partial<SearchHit>;
  return typeof h.title === "string" && typeof h.url === "string" && typeof h.snippet === "string";
}

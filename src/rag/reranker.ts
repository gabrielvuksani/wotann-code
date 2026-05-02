/**
 * reranker — port of haystack's reranker abstraction.
 *
 * Two production-tested fusion strategies, no external models:
 *
 *   1. `reciprocalRankFusion(rankings)` — combines multiple ranked lists
 *      using RRF: score(d) = Σ 1 / (k + rank_i(d)). Standard k = 60.
 *      Deeply cited; works well when component rankers disagree.
 *
 *   2. `crossEncoderRerank(scoreFn)` — wraps a caller-supplied
 *      `(query, docText) => score` into a `Reranker`. Use this to plug a
 *      cross-encoder (Cohere, Jina, local model) without coupling the
 *      retriever to any vendor SDK.
 *
 * Quality bars: stateless, pure, ≤300 LOC, no module globals, no `any`.
 */

// ── Types ──────────────────────────────────────────────────────

export interface RerankInputDoc {
  readonly id: string;
  readonly text: string;
  /** Original retrieval score (caller supplies; reranker may ignore). */
  readonly score: number;
}

export interface RerankedDoc {
  readonly id: string;
  readonly score: number;
}

export interface Reranker {
  readonly rerank: (
    query: string,
    docs: readonly RerankInputDoc[],
  ) => Promise<readonly RerankedDoc[]>;
}

/** Reciprocal Rank Fusion expects multiple already-ranked lists. */
export interface RankedList {
  readonly docs: readonly RerankInputDoc[];
}

export interface RrfOptions {
  /** RRF constant. Standard 60. */
  readonly k?: number;
}

// ── RRF ────────────────────────────────────────────────────────

const DEFAULT_RRF_K = 60;

/**
 * Reciprocal Rank Fusion. Pure synchronous helper. Returns docs sorted by
 * fused score descending. IDs not present in a list contribute 0 from that
 * list. Deduplicates by `id`.
 */
export function reciprocalRankFusion(
  rankings: readonly RankedList[],
  opts: RrfOptions = {},
): readonly RerankedDoc[] {
  const k = Math.max(1, opts.k ?? DEFAULT_RRF_K);
  const scores = new Map<string, number>();
  for (const list of rankings) {
    for (let rank = 0; rank < list.docs.length; rank++) {
      const doc = list.docs[rank];
      if (!doc) continue;
      const inc = 1 / (k + rank + 1);
      scores.set(doc.id, (scores.get(doc.id) ?? 0) + inc);
    }
  }
  return Array.from(scores.entries())
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

/** RRF wrapped as a `Reranker`. The caller supplies the alternative ranking
 *  via `extraRankings(query, docs)`; the resulting lists are fused with the
 *  input ordering. Convenient when you want to inject keyword ranking on top
 *  of a vector list inside a single reranker step.
 */
export function reciprocalRankFusionReranker(
  extraRankings: (query: string, docs: readonly RerankInputDoc[]) => Promise<readonly RankedList[]>,
  opts: RrfOptions = {},
): Reranker {
  return {
    rerank: async (query, docs) => {
      const baseList: RankedList = { docs };
      const extra = await extraRankings(query, docs);
      return reciprocalRankFusion([baseList, ...extra], opts);
    },
  };
}

// ── Cross-encoder ──────────────────────────────────────────────

export type CrossEncoderScoreFn = (query: string, docText: string) => number | Promise<number>;

/**
 * Cross-encoder reranker. Calls `scoreFn(query, docText)` for each doc,
 * then sorts descending. The caller is responsible for the model — this
 * wrapper only enforces shape and order.
 */
export function crossEncoderRerank(scoreFn: CrossEncoderScoreFn): Reranker {
  return {
    rerank: async (query, docs) => {
      const out: RerankedDoc[] = [];
      for (const d of docs) {
        const raw = await scoreFn(query, d.text);
        const score = Number.isFinite(raw) ? raw : 0;
        out.push({ id: d.id, score });
      }
      return out.sort((a, b) => b.score - a.score);
    },
  };
}

// ── Identity (no-op) ───────────────────────────────────────────

/** Pass-through reranker — preserves input order. Useful as a default. */
export function identityReranker(): Reranker {
  return {
    rerank: async (_query, docs) => docs.map((d, idx) => ({ id: d.id, score: docs.length - idx })),
  };
}

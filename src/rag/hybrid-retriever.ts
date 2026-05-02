/**
 * hybrid-retriever — port of ragflow + langflow's hybrid retrieval pattern.
 *
 * Combines vector + keyword retrieval and optional reranking. Both backends
 * are caller-supplied so this module remains provider-agnostic — bring your
 * own embeddings, your own BM25 (or grep), your own cross-encoder.
 *
 * The retriever does the *fusion* logic only:
 *   1. Run vector and keyword backends in parallel.
 *   2. Score-normalize each list (min-max).
 *   3. Linearly blend by `alpha` (vector weight, default 0.5).
 *   4. Optionally pass the blended top-N through the reranker.
 *   5. Return top-K with source spans and per-stage scores.
 *
 * Honest failure envelope. No silent empty: caller learns which stage failed.
 *
 * Quality bars: pure functions, immutable types, no module globals,
 * provider-agnostic, ≤300 LOC.
 */

import type { Reranker } from "./reranker.js";

// ── Types ──────────────────────────────────────────────────────

export interface SourceSpan {
  readonly docId: string;
  readonly start: number;
  readonly end: number;
}

export interface RetrievedDoc {
  readonly id: string;
  readonly text: string;
  readonly score: number;
  readonly span?: SourceSpan;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface ScoredDoc extends RetrievedDoc {
  /** Original vector score (raw, before normalization). 0 if not in vector hits. */
  readonly vectorScore: number;
  /** Original keyword score (raw, before normalization). 0 if not in keyword hits. */
  readonly keywordScore: number;
  /** Reranker score (raw). 0 if reranker not used. */
  readonly rerankerScore: number;
  /** Blended fusion score used for top-K cut. */
  readonly fusedScore: number;
}

export interface VectorBackend {
  /** Returns docs ranked by similarity (higher score = closer). */
  readonly search: (query: string, k: number) => Promise<readonly RetrievedDoc[]>;
}

export interface KeywordBackend {
  /** Returns docs ranked by keyword/BM25 score (higher = better). */
  readonly search: (query: string, k: number) => Promise<readonly RetrievedDoc[]>;
}

export interface HybridRetrieveOptions {
  readonly vector: VectorBackend;
  readonly keyword: KeywordBackend;
  /** Vector weight in `[0,1]`. 0 = keyword-only, 1 = vector-only. Default 0.5. */
  readonly alpha?: number;
  /** How many candidates each backend returns before fusion. Default 50. */
  readonly candidateK?: number;
  /** Final top-K after fusion + rerank. Default 10. */
  readonly topK?: number;
  /** Optional reranker applied after fusion to the top `rerankInput` docs. */
  readonly reranker?: Reranker;
  /** How many fused candidates to feed the reranker. Default 25. */
  readonly rerankInput?: number;
}

export interface RetrieveOk {
  readonly ok: true;
  readonly query: string;
  readonly docs: readonly ScoredDoc[];
  readonly stages: {
    readonly vectorHits: number;
    readonly keywordHits: number;
    readonly fused: number;
    readonly reranked: number;
  };
}

export interface RetrieveErr {
  readonly ok: false;
  readonly stage: "vector" | "keyword" | "rerank" | "validation";
  readonly error: string;
}

export type RetrieveResult = RetrieveOk | RetrieveErr;

// ── Defaults ───────────────────────────────────────────────────

const DEFAULT_ALPHA = 0.5;
const DEFAULT_CANDIDATE_K = 50;
const DEFAULT_TOP_K = 10;
const DEFAULT_RERANK_INPUT = 25;

// ── Helpers ────────────────────────────────────────────────────

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/** Min-max normalize an array of numbers into `[0,1]`. Pure. */
function normalizeScores(scores: readonly number[]): readonly number[] {
  if (scores.length === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  for (const s of scores) {
    if (Number.isFinite(s)) {
      if (s < min) min = s;
      if (s > max) max = s;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return scores.map(() => 0);
  }
  const range = max - min;
  if (range === 0) {
    // All equal → assign 1 so every entry is treated as equally relevant.
    return scores.map(() => 1);
  }
  return scores.map((s) => (Number.isFinite(s) ? (s - min) / range : 0));
}

interface FusionEntry {
  readonly id: string;
  readonly base: RetrievedDoc;
  readonly vectorScore: number;
  readonly keywordScore: number;
  readonly normVector: number;
  readonly normKeyword: number;
}

function buildFusionMap(
  vectorHits: readonly RetrievedDoc[],
  keywordHits: readonly RetrievedDoc[],
): readonly FusionEntry[] {
  const vectorScores = vectorHits.map((d) => d.score);
  const keywordScores = keywordHits.map((d) => d.score);
  const normVec = normalizeScores(vectorScores);
  const normKw = normalizeScores(keywordScores);

  const map = new Map<
    string,
    {
      base: RetrievedDoc;
      vectorScore: number;
      keywordScore: number;
      normVector: number;
      normKeyword: number;
    }
  >();
  vectorHits.forEach((doc, idx) => {
    map.set(doc.id, {
      base: doc,
      vectorScore: doc.score,
      keywordScore: 0,
      normVector: normVec[idx] ?? 0,
      normKeyword: 0,
    });
  });
  keywordHits.forEach((doc, idx) => {
    const existing = map.get(doc.id);
    if (existing) {
      map.set(doc.id, {
        ...existing,
        keywordScore: doc.score,
        normKeyword: normKw[idx] ?? 0,
      });
    } else {
      map.set(doc.id, {
        base: doc,
        vectorScore: 0,
        keywordScore: doc.score,
        normVector: 0,
        normKeyword: normKw[idx] ?? 0,
      });
    }
  });
  return Array.from(map.entries()).map(([id, v]) => ({ id, ...v }));
}

function fuseScores(entries: readonly FusionEntry[], alpha: number): readonly ScoredDoc[] {
  const a = clamp01(alpha);
  return entries.map((e) => {
    const fused = a * e.normVector + (1 - a) * e.normKeyword;
    const out: ScoredDoc = {
      id: e.id,
      text: e.base.text,
      score: fused,
      vectorScore: e.vectorScore,
      keywordScore: e.keywordScore,
      rerankerScore: 0,
      fusedScore: fused,
      ...(e.base.span !== undefined ? { span: e.base.span } : {}),
      ...(e.base.meta !== undefined ? { meta: e.base.meta } : {}),
    };
    return out;
  });
}

// ── Public API ─────────────────────────────────────────────────

export async function hybridRetrieve(
  query: string,
  opts: HybridRetrieveOptions,
): Promise<RetrieveResult> {
  if (typeof query !== "string" || query.length === 0) {
    return { ok: false, stage: "validation", error: "query must be a non-empty string" };
  }
  const candidateK = Math.max(1, opts.candidateK ?? DEFAULT_CANDIDATE_K);
  const topK = Math.max(1, opts.topK ?? DEFAULT_TOP_K);
  const rerankInput = Math.max(1, opts.rerankInput ?? DEFAULT_RERANK_INPUT);
  const alpha = opts.alpha ?? DEFAULT_ALPHA;

  let vectorHits: readonly RetrievedDoc[] = [];
  let keywordHits: readonly RetrievedDoc[] = [];

  try {
    vectorHits = await opts.vector.search(query, candidateK);
  } catch (err) {
    return {
      ok: false,
      stage: "vector",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  try {
    keywordHits = await opts.keyword.search(query, candidateK);
  } catch (err) {
    return {
      ok: false,
      stage: "keyword",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const entries = buildFusionMap(vectorHits, keywordHits);
  const fused = fuseScores(entries, alpha);
  const sorted = [...fused].sort((a, b) => b.fusedScore - a.fusedScore);

  // Optional rerank pass.
  let reranked: readonly ScoredDoc[] = sorted;
  let rerankedCount = 0;
  if (opts.reranker) {
    const head = sorted.slice(0, rerankInput);
    const tail = sorted.slice(rerankInput);
    try {
      const rrInput = head.map((d) => ({ id: d.id, text: d.text, score: d.fusedScore }));
      const rrOut = await opts.reranker.rerank(query, rrInput);
      const byId = new Map(rrOut.map((d) => [d.id, d.score]));
      const newHead: ScoredDoc[] = head.map((d) => {
        const rr = byId.get(d.id) ?? d.fusedScore;
        return { ...d, rerankerScore: rr, score: rr };
      });
      reranked = [...newHead.sort((a, b) => b.score - a.score), ...tail];
      rerankedCount = newHead.length;
    } catch (err) {
      return {
        ok: false,
        stage: "rerank",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: true,
    query,
    docs: reranked.slice(0, topK),
    stages: {
      vectorHits: vectorHits.length,
      keywordHits: keywordHits.length,
      fused: fused.length,
      reranked: rerankedCount,
    },
  };
}

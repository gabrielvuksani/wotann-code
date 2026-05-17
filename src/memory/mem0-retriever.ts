/**
 * Mem0 v3 multi-signal retriever.
 *
 * Implements the ranking equation described in Agent D's competitor
 * synthesis (Mem0 v3 LongMemEval / LoCoMo top-1):
 *
 *   score(query, fact) =  α · cosine_similarity(q, f)
 *                       + β · bm25(q, f)
 *                       + γ · entity_match(q, f)
 *                       + δ · exp(-Δt / τ)
 *
 * where Δt is the age of the fact relative to "now" and τ is a decay
 * time-constant. Weights and τ are tunable per Agent D synthesis.
 *
 * Quality bars honoured:
 *   QB#1  immutability — every RankedFact returned is `Object.freeze`d.
 *   QB#6  honest failure — bad input throws explicitly; empty input
 *         returns an empty (frozen) array, NOT a silent no-op.
 *   QB#7  per-call state — weights and embed function pass via the
 *         constructor; nothing module-global.
 *   QB#11 sibling-site scan — this retriever does not read from any
 *         other store; the store is passed in by the caller.
 *
 * Design note: the embedding signal uses a caller-supplied function so
 * the retriever stays provider-agnostic. The default falls back to the
 * `bigramEmbedding` surrogate from `semantic-cache.ts` so tests run
 * without an LLM. Production callers pass a real embedding model.
 */

import { bigramEmbedding } from "./semantic-cache.js";
import type { Mem0V3Fact } from "./mem0-store.js";

/** Tunable ranking weights. Sum need NOT equal 1 — scores are reported
 * as the raw weighted sum so callers can compare across queries. */
export interface Mem0Weights {
  /** Cosine-similarity weight. Default 1.0. */
  readonly alpha: number;
  /** BM25 weight (or token-overlap surrogate). Default 0.5. */
  readonly beta: number;
  /** Entity-match weight. Default 0.75. */
  readonly gamma: number;
  /** Recency-decay weight. Default 0.25. */
  readonly delta: number;
  /** Recency decay time-constant in ms. Default 7 days. */
  readonly tauMs: number;
}

export const DEFAULT_MEM0_WEIGHTS: Mem0Weights = Object.freeze({
  alpha: 1.0,
  beta: 0.5,
  gamma: 0.75,
  delta: 0.25,
  tauMs: 7 * 24 * 60 * 60 * 1000,
});

/** One ranked fact with the four signal components surfaced. */
export interface RankedFact {
  readonly fact: Mem0V3Fact;
  readonly score: number;
  readonly components: {
    readonly cosine: number;
    readonly bm25: number;
    readonly entityMatch: number;
    readonly recency: number;
  };
}

export interface Mem0RetrieveInput {
  readonly query: string;
  readonly facts: readonly Mem0V3Fact[];
  /** Top-K cap. Default 10. */
  readonly k?: number;
  /** Clock override for deterministic tests. Defaults to Date.now. */
  readonly now?: () => number;
}

/**
 * Caller-supplied embedding function. Returns a dense vector for the
 * input text. Default: char-bigram surrogate from `semantic-cache.ts`.
 */
export type Mem0Embedder = (text: string) => readonly number[];

export interface Mem0RetrieverOptions {
  readonly weights?: Partial<Mem0Weights>;
  readonly embed?: Mem0Embedder;
}

// ── Signal helpers ─────────────────────────────────────

function cosine(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i += 1) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    dot += ai * bi;
    aa += ai * ai;
    bb += bi * bi;
  }
  const denom = Math.sqrt(aa) * Math.sqrt(bb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Token-overlap BM25 surrogate. Real BM25 needs a corpus-wide IDF table;
 * for a single retrieve call we approximate with TF over the query
 * tokens. Callers that want true BM25 can pre-compute `fact.bm25` and
 * we'll use that instead.
 */
function bm25Surrogate(queryTokens: readonly string[], factText: string): number {
  if (queryTokens.length === 0) return 0;
  const factTokens = factText
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter((t) => t.length > 0);
  if (factTokens.length === 0) return 0;
  const factSet = new Set(factTokens);
  let hits = 0;
  for (const qt of queryTokens) {
    if (factSet.has(qt)) hits += 1;
  }
  // Normalise by query length so longer queries don't dominate.
  return hits / queryTokens.length;
}

/**
 * Entity-match: count of query tokens present in fact.entities (case-
 * insensitive substring on either side). Normalised by entity count.
 */
function entityMatch(query: string, entities: readonly string[]): number {
  if (entities.length === 0) return 0;
  const ql = query.toLowerCase();
  let hits = 0;
  for (const e of entities) {
    const el = e.toLowerCase();
    if (el.length > 0 && (ql.includes(el) || el.split(/\s+/).some((p) => ql.includes(p)))) {
      hits += 1;
    }
  }
  return Math.min(1, hits / entities.length);
}

function recency(factTimestamp: number, now: number, tauMs: number): number {
  if (!Number.isFinite(factTimestamp) || !Number.isFinite(now) || tauMs <= 0) return 0;
  const dt = Math.max(0, now - factTimestamp);
  return Math.exp(-dt / tauMs);
}

/**
 * Per-call retriever. Build one per request — there is no shared state
 * to amortise across calls (the embedding function is stateless, and
 * the candidate pool is supplied per call).
 */
export class Mem0Retriever {
  private readonly weights: Mem0Weights;
  private readonly embed: Mem0Embedder;

  constructor(options: Mem0RetrieverOptions = {}) {
    this.weights = Object.freeze({
      ...DEFAULT_MEM0_WEIGHTS,
      ...(options.weights ?? {}),
    });
    this.embed = options.embed ?? ((text) => bigramEmbedding(text));
  }

  /** Multi-signal rank + top-k cut. */
  retrieve(input: Mem0RetrieveInput): readonly RankedFact[] {
    if (typeof input.query !== "string" || input.query.length === 0) {
      throw new Error("Mem0Retriever.retrieve: query must be a non-empty string.");
    }
    if (input.facts.length === 0) return Object.freeze([]);
    const k =
      input.k !== undefined && Number.isFinite(input.k) && input.k > 0 ? Math.floor(input.k) : 10;
    const now = (input.now ?? Date.now)();
    const queryTokens = Object.freeze(
      input.query
        .toLowerCase()
        .split(/[^a-z0-9]+/g)
        .filter((t) => t.length > 0),
    );
    const queryVec = this.embed(input.query);
    const w = this.weights;

    const ranked: RankedFact[] = [];
    for (const fact of input.facts) {
      const cos =
        fact.embedding !== undefined
          ? cosine(queryVec, fact.embedding)
          : cosine(queryVec, this.embed(fact.text));
      // Prefer caller-supplied bm25 when present; otherwise surrogate.
      const bm = fact.bm25 !== undefined ? fact.bm25 : bm25Surrogate(queryTokens, fact.text);
      const ent = entityMatch(input.query, fact.entities ?? []);
      const rec = recency(fact.timestamp, now, w.tauMs);
      const score = w.alpha * cos + w.beta * bm + w.gamma * ent + w.delta * rec;
      ranked.push(
        Object.freeze({
          fact,
          score,
          components: Object.freeze({
            cosine: cos,
            bm25: bm,
            entityMatch: ent,
            recency: rec,
          }),
        }),
      );
    }
    ranked.sort((a, b) => b.score - a.score);
    return Object.freeze(ranked.slice(0, k));
  }
}

/** Factory helper. */
export function createMem0Retriever(options: Mem0RetrieverOptions = {}): Mem0Retriever {
  return new Mem0Retriever(options);
}

/**
 * One-shot convenience. Mirrors the `mem0Retrieve(...)` exported from
 * lib.ts so callers don't need to construct the retriever explicitly.
 */
export function mem0Retrieve(
  input: Mem0RetrieveInput,
  options: Mem0RetrieverOptions = {},
): readonly RankedFact[] {
  return new Mem0Retriever(options).retrieve(input);
}

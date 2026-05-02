/**
 * Smallville observation -> memory pipeline —
 * inspired by https://github.com/joonspk-research/generative_agents.
 *
 * WHAT
 *   Pure-function pipeline that ingests `Observation` records and
 *   stores them as `MemoryRecord`s scored by importance. Retrieves
 *   memories by Smallville's exact composite formula:
 *      score = recency × relevance × importance
 *   where:
 *      recency   = exp(-decayRate × deltaTicks)     (exponential decay)
 *      relevance = cosine of pre-supplied query vec & memory vec
 *      importance= scalar in [0,1] from {@link scoreImportance}
 *
 * WHY
 *   src/orchestration/multi-agent-society stores memories but does
 *   NOT implement Smallville's exact retrieval scoring. This module
 *   adds it as a separate, side-effect-free pipeline. Distinct from
 *   src/orchestration/reflection-stream (which is reflection-only).
 *
 * QUALITY BARS
 *   QB #6  honest stubs — empty memory returns empty retrieval,
 *          never a fake "default" record.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export interface Observation {
  readonly tick: number;
  readonly content: string;
  /** Embedding vector. Caller-provided; this module does not embed. */
  readonly embedding: readonly number[];
}

export interface MemoryRecord {
  readonly tick: number;
  readonly content: string;
  readonly embedding: readonly number[];
  /** Importance scalar in [0, 1]. */
  readonly importance: number;
}

export interface RetrievalQuery {
  readonly embedding: readonly number[];
  readonly currentTick: number;
  /** Decay rate per tick, e.g. 0.01 (slow), 0.5 (fast). Must be > 0. */
  readonly decayRate: number;
  readonly topK: number;
}

export interface RetrievalResult {
  readonly memory: MemoryRecord;
  readonly score: number;
  readonly recency: number;
  readonly relevance: number;
}

// ── Importance scoring ────────────────────────────────────

/**
 * Smallville's importance scoring — heuristic without LLM. Returns a
 * scalar in [0, 1] based on content cues. NOT a substitute for an
 * LLM rater; this is the offline / fixture path so tests are
 * deterministic and tokens are not burned.
 */
export function scoreImportance(content: string): number {
  if (typeof content !== "string" || content.length === 0) return 0;
  const lc = content.toLowerCase();
  // Strong cues that indicate emotional/social/goal-relevant events.
  const strong = ["died", "marriage", "fired", "fight", "love", "breakthrough"];
  const medium = ["meeting", "promised", "decided", "argued", "celebrated"];
  const weak = ["walked", "saw", "ate", "slept", "passed by"];
  let s = 0.1;
  for (const w of strong) if (lc.includes(w)) s = Math.max(s, 0.9);
  for (const w of medium) if (lc.includes(w)) s = Math.max(s, 0.55);
  for (const w of weak) if (lc.includes(w)) s = Math.max(s, 0.2);
  return Math.min(1, s);
}

/** Convert an observation into a memory record by attaching importance. */
export function ingest(obs: Observation): MemoryRecord {
  if (!Number.isFinite(obs.tick) || obs.tick < 0) {
    throw new Error(`observation.tick must be finite >=0, got ${obs.tick}`);
  }
  return Object.freeze({
    tick: obs.tick,
    content: obs.content,
    embedding: Object.freeze([...obs.embedding]),
    importance: scoreImportance(obs.content),
  });
}

// ── Retrieval ─────────────────────────────────────────────

/**
 * Retrieve memories scored by Smallville's exact formula:
 *    score = recency × relevance × importance
 *
 * Returns top-K results sorted by score descending. Empty input
 * yields empty output.
 */
export function retrieve(
  memories: readonly MemoryRecord[],
  query: RetrievalQuery,
): readonly RetrievalResult[] {
  // Validate query BEFORE the empty-memory short-circuit so callers
  // that pass garbage parameters fail loudly even when the memory
  // store happens to be empty.
  if (!Number.isFinite(query.decayRate) || query.decayRate <= 0) {
    throw new Error(`decayRate must be > 0, got ${query.decayRate}`);
  }
  if (!Number.isFinite(query.topK) || query.topK < 1) {
    throw new Error(`topK must be >=1, got ${query.topK}`);
  }
  if (memories.length === 0) return [];
  const out: RetrievalResult[] = [];
  for (const m of memories) {
    const delta = Math.max(0, query.currentTick - m.tick);
    const recency = Math.exp(-query.decayRate * delta);
    const relevance = cosine(query.embedding, m.embedding);
    const score = recency * relevance * m.importance;
    out.push({ memory: m, score, recency, relevance });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, query.topK);
}

// ── Internals ─────────────────────────────────────────────

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    dot += ai * bi;
    na += ai * ai;
    nb += bi * bi;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom === 0) return 0;
  return dot / denom;
}

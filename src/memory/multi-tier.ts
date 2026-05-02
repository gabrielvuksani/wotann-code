/**
 * multi-tier — port of mem0ai/mem0 multi-tier memory.
 *
 * mem0's three-tier model:
 *   - WORKING memory: last N conversational turns (fast, recency-biased).
 *   - EPISODIC memory: per-session blocks of related turns.
 *   - SEMANTIC memory: extracted atomic facts (subject-predicate-object).
 *
 * Existing WOTANN modules already cover much of this:
 *   - working ≈ session window (we maintain an in-memory turn buffer).
 *   - episodic ≈ `episodic-memory.ts` (sessions/blocks already exist).
 *   - semantic ≈ extracted facts via `intelligence/fact-extraction.ts`
 *     and the existing `agent-facts.ts` retrieval surface.
 *
 * This module is a THIN wrapper that:
 *   1) Holds an immutable snapshot of working turns (last 50 by
 *      default) per session — pure value, no DB.
 *   2) Borrows the existing MemoryStore for episodic and semantic
 *      lookups, but exposes a single `query(text)` that searches all
 *      three in priority order: working → episodic → semantic.
 *   3) Returns a unified `MultiTierHit[]` so callers don't have to
 *      reconcile heterogeneous shapes.
 *
 * Quality bars:
 *   - Bar #6: never silently consume search errors — wraps store calls
 *     in try/catch and reports `errors[]` in the result.
 *   - Bar #7: PER-SESSION state. The wrapper takes a sessionId in
 *     constructor; module-global is forbidden.
 *   - Bar #11 / #14: no duplicate FTS — semantic search delegates to
 *     `store.search()`.
 */

import type { MemoryEntry, MemoryStore } from "./store.js";

// ── Public types ───────────────────────────────────────────────

export interface WorkingTurn {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly timestampMs: number;
}

export type MultiTierLayer = "working" | "episodic" | "semantic";

export interface MultiTierHit {
  readonly layer: MultiTierLayer;
  readonly score: number;
  readonly content: string;
  /** When known, the underlying entry id (semantic/episodic). */
  readonly entryId?: string;
  /** When known, the underlying entry shape. */
  readonly entry?: MemoryEntry;
  /** When known, the working-turn id (working layer). */
  readonly turnId?: string;
}

export interface MultiTierQueryOptions {
  /** Max hits per layer. Default 5 each; total ≤ 15. */
  readonly perLayerLimit?: number;
  /** Skip a layer entirely. */
  readonly skipLayers?: readonly MultiTierLayer[];
}

export interface MultiTierQueryResult {
  readonly hits: readonly MultiTierHit[];
  readonly errors: readonly string[];
}

export interface MultiTierMemoryOptions {
  /** Working buffer size (default 50, mem0 default). */
  readonly workingCapacity?: number;
}

// ── Implementation ────────────────────────────────────────────

const DEFAULT_WORKING_CAPACITY = 50;
const DEFAULT_PER_LAYER = 5;

/**
 * Multi-tier memory for ONE session. Keeps a per-instance working
 * buffer; episodic + semantic queries delegate to the underlying
 * MemoryStore. Returns NEW arrays on every accessor (immutable shape).
 */
export class MultiTierMemory {
  private readonly store: MemoryStore;
  private readonly sessionId: string;
  private readonly capacity: number;
  /** Internal mutable buffer; never exposed by reference. */
  private working: WorkingTurn[];

  constructor(store: MemoryStore, sessionId: string, options: MultiTierMemoryOptions = {}) {
    if (!sessionId || sessionId.length === 0) {
      throw new Error("MultiTierMemory: sessionId is required");
    }
    this.store = store;
    this.sessionId = sessionId;
    this.capacity = Math.max(1, options.workingCapacity ?? DEFAULT_WORKING_CAPACITY);
    this.working = [];
  }

  /** Add a turn to the working window. Evicts oldest when capacity exceeded. */
  recordTurn(turn: WorkingTurn): void {
    // Push then trim — single allocation when within capacity.
    this.working.push(turn);
    if (this.working.length > this.capacity) {
      this.working = this.working.slice(this.working.length - this.capacity);
    }
  }

  /** Snapshot of the working window (newest last). Always a fresh array. */
  getWorking(): readonly WorkingTurn[] {
    return [...this.working];
  }

  /**
   * Query all three tiers in priority order. Returns hits grouped per
   * layer; errors are surfaced rather than silently swallowed.
   */
  query(text: string, options: MultiTierQueryOptions = {}): MultiTierQueryResult {
    if (!text || text.trim().length === 0) {
      return { hits: [], errors: [] };
    }
    const perLayer = Math.max(1, options.perLayerLimit ?? DEFAULT_PER_LAYER);
    const skip = new Set(options.skipLayers ?? []);
    const hits: MultiTierHit[] = [];
    const errors: string[] = [];

    if (!skip.has("working")) {
      try {
        const workingHits = scoreWorking(this.working, text, perLayer);
        for (const h of workingHits) hits.push(h);
      } catch (err) {
        errors.push(`working: ${errMsg(err)}`);
      }
    }

    if (!skip.has("episodic")) {
      try {
        const episodicHits = searchEpisodic(this.store, this.sessionId, text, perLayer);
        for (const h of episodicHits) hits.push(h);
      } catch (err) {
        errors.push(`episodic: ${errMsg(err)}`);
      }
    }

    if (!skip.has("semantic")) {
      try {
        const semanticHits = searchSemantic(this.store, text, perLayer);
        for (const h of semanticHits) hits.push(h);
      } catch (err) {
        errors.push(`semantic: ${errMsg(err)}`);
      }
    }
    return { hits, errors };
  }
}

// ── Layer scorers ──────────────────────────────────────────────

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Score working turns by lowercase substring overlap. Cheap, biased
 * toward recency (newest gets +0.1 boost).
 */
function scoreWorking(
  buffer: readonly WorkingTurn[],
  query: string,
  limit: number,
): readonly MultiTierHit[] {
  const tokens = tokenize(query);
  if (tokens.length === 0 || buffer.length === 0) return [];
  const ranked: Array<{
    readonly turn: WorkingTurn;
    readonly score: number;
    readonly index: number;
  }> = [];
  for (let i = 0; i < buffer.length; i++) {
    const turn = buffer[i];
    if (!turn) continue;
    const lc = turn.content.toLowerCase();
    let matched = 0;
    for (const t of tokens) if (lc.includes(t)) matched += 1;
    if (matched === 0) continue;
    const recencyBoost = (i + 1) / buffer.length / 10; // 0..0.1
    const score = matched / tokens.length + recencyBoost;
    ranked.push({ turn, score, index: i });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, limit).map((r) => ({
    layer: "working" as const,
    score: r.score,
    content: r.turn.content,
    turnId: r.turn.id,
  }));
}

/** Lowercase-token split — drops 1-char tokens and obvious stopwords. */
const STOPWORDS = new Set(["the", "a", "an", "is", "are", "of", "to", "in", "and", "or"]);
function tokenize(s: string): readonly string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Episodic = session-scoped store search. */
function searchEpisodic(
  store: MemoryStore,
  sessionId: string,
  query: string,
  limit: number,
): readonly MultiTierHit[] {
  const results = store.search(query, limit * 2); // overshoot; filter below
  const hits: MultiTierHit[] = [];
  for (const r of results) {
    if (r.entry.sessionId !== sessionId) continue;
    hits.push({
      layer: "episodic",
      score: r.score,
      content: r.entry.value,
      entryId: r.entry.id,
      entry: r.entry,
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Semantic = full-store search (cross-session facts). */
function searchSemantic(store: MemoryStore, query: string, limit: number): readonly MultiTierHit[] {
  const results = store.search(query, limit);
  return results.map((r) => ({
    layer: "semantic" as const,
    score: r.score,
    content: r.entry.value,
    entryId: r.entry.id,
    entry: r.entry,
  }));
}

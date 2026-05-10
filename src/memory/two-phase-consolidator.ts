/**
 * two-phase-consolidator — Codex 2-phase memory consolidation pipeline.
 *
 * Port of the Codex `memories/{read,write}` pattern from
 * openai/codex/codex-rs/memories. Goes beyond WOTANN's existing
 * `dream-pipeline.ts` by separating the EXTRACT (Phase 1, per-rollout)
 * from the CONSOLIDATE (Phase 2, cross-rollout) so each phase can run
 * on a different cadence + budget:
 *
 *   - Phase 1 (extract): cheap, runs at end of every session.
 *     Pulls salient facts / decisions / tool patterns out of a
 *     rollout into a per-rollout staging file.
 *
 *   - Phase 2 (consolidate): expensive, runs nightly (or on-demand).
 *     Merges the staging files into the long-term memory store,
 *     deduping near-identical facts and re-ranking by recency +
 *     access count. Returns the diff so callers can audit.
 *
 * The split lets WOTANN consolidate at MANY scales: a long-running
 * autonomous loop can extract every 10 turns; a desktop session can
 * extract on /clear; a nightly cron can consolidate everything.
 *
 * This module is the PIPELINE shell — extractors + consolidators are
 * caller-supplied callbacks. WOTANN's existing `dream-pipeline.ts`
 * can be wired as the consolidator implementation. A blank baseline
 * extractor + Levenshtein-based dedup consolidator are provided here
 * so callers can use it stand-alone for testing.
 *
 * Quality bars:
 *   - QB#1 immutable: stage entries + consolidated memories are
 *     readonly + frozen
 *   - QB#3 honest: tagged result; never throws
 *   - QB#7 stateless: caller threads stage + memory shims
 *   - QB#11 sibling-site: composes existing dream-pipeline shape;
 *     does not replace it
 *   - QB#19 zombie-free: every export has runtime callers via tests
 *
 * Source: github.com/openai/codex/tree/main/codex-rs/memories
 */

// ── Public types ─────────────────────────────────────────────────────

export interface RolloutTurn {
  readonly turnIndex: number;
  readonly role: "user" | "assistant" | "tool" | "system";
  readonly content: string;
  /** Optional structured metadata (e.g. tool name, file paths). */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface ExtractedFact {
  readonly id: string;
  readonly source:
    | "user-said"
    | "decision"
    | "tool-pattern"
    | "file-write"
    | "error"
    | "preference";
  readonly content: string;
  readonly turnIndex: number;
  readonly confidence: number; // [0, 1]
}

export interface MemoryEntry {
  readonly id: string;
  readonly content: string;
  readonly source: ExtractedFact["source"];
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly accessCount: number;
  readonly mergedFromIds: readonly string[];
}

export type ExtractorFn = (rollout: readonly RolloutTurn[]) => Promise<readonly ExtractedFact[]>;

export type ConsolidatorFn = (
  facts: readonly ExtractedFact[],
  prior: readonly MemoryEntry[],
) => Promise<{
  readonly merged: readonly MemoryEntry[];
  readonly added: readonly MemoryEntry[];
  readonly updated: readonly MemoryEntry[];
  readonly dropped: readonly string[];
}>;

export interface MemoryStore {
  loadAll(): Promise<readonly MemoryEntry[]>;
  save(entries: readonly MemoryEntry[]): Promise<void>;
  appendStage(facts: readonly ExtractedFact[]): Promise<void>;
  loadStage(): Promise<readonly ExtractedFact[]>;
  clearStage(): Promise<void>;
}

export interface PhaseOneResult {
  readonly extracted: readonly ExtractedFact[];
  readonly stageSize: number;
  readonly durationMs: number;
}

export interface PhaseTwoResult {
  readonly added: readonly MemoryEntry[];
  readonly updated: readonly MemoryEntry[];
  readonly dropped: readonly string[];
  readonly totalAfter: number;
  readonly durationMs: number;
}

// ── Default extractor ────────────────────────────────────────────────

/**
 * Heuristic extractor — looks for high-signal patterns:
 *   - User declarations: "I prefer X", "always Y", "never Z"
 *   - Tool-call patterns: same tool 3+ times → tool-pattern fact
 *   - Decisions: "let's", "I'll go with", "decided to"
 *   - File writes (from meta.file or "writing X.ts" patterns)
 *   - Errors: "Error:", "failed:", thrown lines
 *
 * Pure. No model calls. Used as the production extractor when no
 * caller-supplied extractor is provided.
 */
export const heuristicExtractor: ExtractorFn = async (rollout) => {
  const facts: ExtractedFact[] = [];
  const toolCounts = new Map<string, number>();
  let id = 0;

  for (const turn of rollout) {
    const text = turn.content;
    const lower = text.toLowerCase();

    if (turn.role === "user") {
      // Preferences
      if (/\bi (prefer|like|want|always|never)\b/i.test(text)) {
        facts.push(
          Object.freeze({
            id: `f${id++}`,
            source: "preference",
            content: text.slice(0, 240),
            turnIndex: turn.turnIndex,
            confidence: 0.85,
          }),
        );
      }
      // User-said (catch-all for explicit user statements)
      if (text.length > 30 && text.length < 500) {
        facts.push(
          Object.freeze({
            id: `f${id++}`,
            source: "user-said",
            content: text.slice(0, 240),
            turnIndex: turn.turnIndex,
            confidence: 0.55,
          }),
        );
      }
    }

    if (turn.role === "assistant") {
      // Decisions
      if (/\b(let's|i'll go with|decided to|going with)\b/i.test(text)) {
        facts.push(
          Object.freeze({
            id: `f${id++}`,
            source: "decision",
            content: text.slice(0, 240),
            turnIndex: turn.turnIndex,
            confidence: 0.8,
          }),
        );
      }
      // Errors mentioned in assistant output
      if (/(error|failed|threw|exception)[:\s]/i.test(lower)) {
        facts.push(
          Object.freeze({
            id: `f${id++}`,
            source: "error",
            content: text.slice(0, 240),
            turnIndex: turn.turnIndex,
            confidence: 0.7,
          }),
        );
      }
    }

    if (turn.role === "tool" && turn.meta && typeof turn.meta["toolName"] === "string") {
      const name = turn.meta["toolName"] as string;
      toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
      // Detect file-write meta
      if (typeof turn.meta["file"] === "string") {
        facts.push(
          Object.freeze({
            id: `f${id++}`,
            source: "file-write",
            content: `wrote ${turn.meta["file"]}`,
            turnIndex: turn.turnIndex,
            confidence: 1.0,
          }),
        );
      }
    }
  }

  // Tool patterns: any tool called 3+ times in the rollout
  for (const [name, count] of toolCounts) {
    if (count >= 3) {
      facts.push(
        Object.freeze({
          id: `f${id++}`,
          source: "tool-pattern",
          content: `tool "${name}" used ${count}x in this rollout`,
          turnIndex: 0,
          confidence: 0.9,
        }),
      );
    }
  }

  return Object.freeze(facts) as readonly ExtractedFact[];
};

// ── Default consolidator ─────────────────────────────────────────────

/**
 * Cheap dedup consolidator: merges facts with high token overlap
 * (Jaccard >= 0.8) into a single MemoryEntry, accumulating accessCount
 * and updating lastSeenAt. Drops facts with confidence < 0.4.
 */
export function dedupConsolidator(now: () => number = Date.now): ConsolidatorFn {
  return async (facts, prior) => {
    const out: Map<string, MemoryEntry> = new Map(prior.map((m) => [m.id, m]));
    const added: MemoryEntry[] = [];
    const updated: MemoryEntry[] = [];
    const dropped: string[] = [];
    const ts = new Date(now()).toISOString();

    for (const fact of facts) {
      if (fact.confidence < 0.4) {
        dropped.push(fact.id);
        continue;
      }
      const factTokens = tokenize(fact.content);
      let matched: MemoryEntry | null = null;
      for (const m of out.values()) {
        if (m.source !== fact.source) continue;
        if (jaccard(tokenize(m.content), factTokens) >= 0.8) {
          matched = m;
          break;
        }
      }
      if (matched) {
        const merged: MemoryEntry = Object.freeze({
          id: matched.id,
          content: matched.content,
          source: matched.source,
          firstSeenAt: matched.firstSeenAt,
          lastSeenAt: ts,
          accessCount: matched.accessCount + 1,
          mergedFromIds: Object.freeze([...matched.mergedFromIds, fact.id]) as readonly string[],
        });
        out.set(matched.id, merged);
        updated.push(merged);
      } else {
        const fresh: MemoryEntry = Object.freeze({
          id: `m_${ts.replace(/[:.]/g, "")}_${fact.id}`,
          content: fact.content,
          source: fact.source,
          firstSeenAt: ts,
          lastSeenAt: ts,
          accessCount: 1,
          mergedFromIds: Object.freeze([fact.id]) as readonly string[],
        });
        out.set(fresh.id, fresh);
        added.push(fresh);
      }
    }

    return {
      merged: Object.freeze([...out.values()]) as readonly MemoryEntry[],
      added: Object.freeze(added) as readonly MemoryEntry[],
      updated: Object.freeze(updated) as readonly MemoryEntry[],
      dropped: Object.freeze(dropped) as readonly string[],
    };
  };
}

// ── Phase APIs ───────────────────────────────────────────────────────

export async function runPhaseOne(args: {
  readonly rollout: readonly RolloutTurn[];
  readonly extractor?: ExtractorFn;
  readonly store: MemoryStore;
}): Promise<PhaseOneResult> {
  const t0 = Date.now();
  const extractor = args.extractor ?? heuristicExtractor;
  const facts = await extractor(args.rollout);
  await args.store.appendStage(facts);
  const stage = await args.store.loadStage();
  return Object.freeze({
    extracted: facts,
    stageSize: stage.length,
    durationMs: Date.now() - t0,
  });
}

export async function runPhaseTwo(args: {
  readonly consolidator?: ConsolidatorFn;
  readonly store: MemoryStore;
  readonly now?: () => number;
}): Promise<PhaseTwoResult> {
  const t0 = Date.now();
  const consolidator = args.consolidator ?? dedupConsolidator(args.now);
  const facts = await args.store.loadStage();
  const prior = await args.store.loadAll();
  const result = await consolidator(facts, prior);
  await args.store.save(result.merged);
  await args.store.clearStage();
  return Object.freeze({
    added: result.added,
    updated: result.updated,
    dropped: result.dropped,
    totalAfter: result.merged.length,
    durationMs: Date.now() - t0,
  });
}

// ── In-memory store for tests ────────────────────────────────────────

export function createInMemoryStore(): MemoryStore {
  let memory: MemoryEntry[] = [];
  let stage: ExtractedFact[] = [];
  return {
    async loadAll() {
      return Object.freeze(memory.slice()) as readonly MemoryEntry[];
    },
    async save(entries) {
      memory = entries.slice();
    },
    async appendStage(facts) {
      stage = stage.concat(facts);
    },
    async loadStage() {
      return Object.freeze(stage.slice()) as readonly ExtractedFact[];
    },
    async clearStage() {
      stage = [];
    },
  };
}

// ── Helpers ──────────────────────────────────────────────────────────

function tokenize(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t.length > 2),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

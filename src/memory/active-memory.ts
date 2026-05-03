/**
 * Active Memory engine (S3-5).
 *
 * Ports the OpenClaw "active memory" pattern: a fast blocking sub-agent
 * that runs BEFORE the main reply and decides whether to (a) extract
 * memory-worthy facts from the user message and write them to memory,
 * or (b) recall relevant prior memory and inject it into the next
 * prompt's context. The whole point is to keep the memory write/read
 * loop tight and synchronous instead of relying on the dream pipeline
 * to catch up async overnight.
 *
 * Architecture:
 *
 *   user prompt
 *      │
 *      ▼
 *   classifyMessage → "fact" | "preference" | "decision" | "question" | "other"
 *      │
 *      ├─ fact|preference|decision → extractObservations + memoryStore.write
 *      │
 *      └─ question → memoryStore.search(prompt) + return context for injection
 *      │
 *      ▼
 *   main runtime.query() runs with memory now warm
 *
 * Classifier is intentionally pattern-based (not LLM) for speed —
 * pre-query extraction MUST stay synchronous + cheap or the whole
 * pipeline slows down. Pattern hits are high-precision (only fire on
 * very confident signals); recall on borderline cases falls to the
 * existing dream pipeline which has the time budget for LLM extraction.
 */

import type { MemoryStore } from "./store.js";
import {
  buildMemoryContext,
  type MemoryHit,
  type MemoryContextBudget,
  type SpaceFile,
} from "./context-builder.js";
import type { Space } from "../context/spaces.js";
import { estimateContextBudget, type ContextBudgetEstimate } from "../context/budget-estimator.js";

export type MessageClass = "fact" | "preference" | "decision" | "question" | "other";

export interface ExtractedObservation {
  readonly type: MessageClass;
  readonly content: string;
  readonly confidence: number;
  readonly source: "active-memory";
}

export interface ActiveMemoryResult {
  /** Classification of the user message. */
  readonly classification: MessageClass;
  /** Observations extracted from the message (zero or more). */
  readonly observations: readonly ExtractedObservation[];
  /** Relevant prior memory to inject into the next prompt's context. */
  readonly contextPrefix: string | null;
  /** Total time spent in active-memory pre-processing. */
  readonly durationMs: number;
}

// ── Pattern-based classifier ────────────────────────────────

const PREFERENCE_PATTERNS: readonly RegExp[] = [
  /\bI (prefer|like|love|hate|dislike|always|never)\b/i,
  /\bdon'?t (do|use|like|want)\b/i,
  /\bplease (always|never|stop|don'?t|do)\b/i,
  /\bmy preference is\b/i,
  /\bI want you to\b/i,
];

const DECISION_PATTERNS: readonly RegExp[] = [
  /\bwe (decided|chose|picked|went with|are using)\b/i,
  /\blet'?s (use|go with|pick|choose)\b/i,
  /\bwe'?ll (use|go with|stick with)\b/i,
  /\bdecision: /i,
  /\bI'?m (going|gonna) (to )?use\b/i,
];

const FACT_PATTERNS: readonly RegExp[] = [
  /\bmy (name|email|phone|address|company|role|team) is\b/i,
  /\bthe (project|repo|database|server|api) is\b/i,
  /\bI work (at|for|on|with)\b/i,
  /\b(my|our) (deadline|target|goal|priority) is\b/i,
];

const QUESTION_PATTERNS: readonly RegExp[] = [
  /\b(what|which|where|when|who|why|how) (is|are|do|did|can|should|would|could)\b/i,
  /\?\s*$/, // ends with question mark
  /\bremember\b/i,
  /\brecall\b/i,
  /\b(do|did) you (know|remember)\b/i,
];

function classifyMessage(message: string): MessageClass {
  // Order matters — more-specific patterns first.
  if (DECISION_PATTERNS.some((p) => p.test(message))) return "decision";
  if (PREFERENCE_PATTERNS.some((p) => p.test(message))) return "preference";
  if (FACT_PATTERNS.some((p) => p.test(message))) return "fact";
  if (QUESTION_PATTERNS.some((p) => p.test(message))) return "question";
  return "other";
}

/**
 * Extract structured observations from a classified message. Stays
 * pattern-based — no LLM call — to keep the pre-query path under
 * 50ms even on slow systems.
 */
function extractObservations(
  message: string,
  classification: MessageClass,
): readonly ExtractedObservation[] {
  if (classification === "other" || classification === "question") return [];
  // Trim to a sensible length for storage; the full message is in
  // session history anyway.
  const content = message.length > 500 ? message.slice(0, 500) + "…" : message;
  return [
    {
      type: classification,
      content,
      confidence: 0.85, // pattern-based: high confidence by construction
      source: "active-memory",
    },
  ];
}

// ── Memory recall for question messages ─────────────────────

/**
 * Minimum length for a recall token. One-char tokens produce FTS5
 * noise and very short stopwords (e.g., "do", "is") explode the
 * match set with no signal.
 */
const MIN_RECALL_TOKEN_LEN = 3;

/**
 * Stopwords dropped before building the FTS5 query. Pattern-based
 * classification has already fired, so we're safe to aggressively
 * strip function words here.
 */
const RECALL_STOPWORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "what",
  "which",
  "where",
  "when",
  "who",
  "why",
  "how",
  "did",
  "does",
  "was",
  "are",
  "you",
  "your",
  "have",
  "has",
  "had",
  "can",
  "should",
  "would",
  "could",
  "about",
  "from",
  "into",
  "onto",
  "some",
  "any",
  "all",
  "not",
]);

/**
 * MemoryStore.search() passes its `query` argument directly to FTS5's
 * MATCH clause, which has a strict operator syntax. Natural-language
 * questions like `"What did we decide about OAuth?"` contain operator
 * characters (`?`, `"`, `.`, `:`, `-`) and throw
 * `fts5: syntax error near "?"`. Sanitizing the query here keeps the
 * fix contained to active-memory (out-of-scope files are not touched).
 *
 * Strategy: tokenize on non-alphanumeric characters, drop stopwords
 * and tokens shorter than `MIN_RECALL_TOKEN_LEN`, de-duplicate, and
 * join with " OR " so FTS5 treats the list as a Boolean union.
 */
function toFtsQuery(message: string): string | null {
  const tokens = message
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((t) => t.length >= MIN_RECALL_TOKEN_LEN && !RECALL_STOPWORDS.has(t));
  const unique = Array.from(new Set(tokens));
  if (unique.length === 0) return null;
  // Cap token count — very long prompts otherwise generate huge MATCH
  // expressions that hurt perf without improving recall.
  return unique.slice(0, 12).join(" OR ");
}

/**
 * Recall-path configuration.
 *   - useTempr: route through `memoryStore.temprSearch()` (4-channel
 *     vector+bm25+entity+temporal). Heavier cost but stronger signal on
 *     factual/entity-heavy prompts. Takes precedence over recallMode.
 *   - recallMode: name of a registered retrieval mode on the store's
 *     retrieval registry (e.g. "time-decay", "fuzzy-match"). When set
 *     and TEMPR is off, recall dispatches through `searchWithMode`.
 *   - Default (both unset): legacy FTS5 `store.search()` — the
 *     zero-cost path that has always worked.
 */
export interface RecallOptions {
  readonly useTempr?: boolean;
  readonly recallMode?: string;
}

/**
 * For question messages, search memory for relevant prior facts /
 * preferences / decisions and format them as a context prefix the
 * runtime can prepend to the user prompt. Capped at 3 results to
 * avoid context-window pressure.
 *
 * When `opts.useTempr` is set, routes through `memoryStore.temprSearch()`
 * (M4 — 4-channel vector+bm25+entity+temporal hybrid). When
 * `opts.recallMode` is set (and TEMPR is off), routes through
 * `memoryStore.searchWithMode()` (M6 — named retrieval modes like
 * time-decay, fuzzy-match). Otherwise falls back to FTS5 `store.search()`
 * — the default path. Any failure in the opt-in paths honestly falls
 * back to FTS5 rather than returning null, so a misconfigured mode
 * never kills recall entirely.
 */
async function recallContextAsync(
  message: string,
  memoryStore: MemoryStore | null,
  opts: RecallOptions,
): Promise<string | null> {
  if (!memoryStore) return null;
  const query = toFtsQuery(message);
  if (!query) return null;

  // M4 TEMPR path — gated on opts.useTempr.
  if (opts.useTempr) {
    try {
      const hits = await memoryStore.temprSearch(query, { topK: 3 });
      const values: string[] = [];
      for (const h of hits.hits) {
        const value = h.entry?.value;
        if (typeof value === "string" && value.length > 0) {
          values.push(value);
        }
      }
      if (values.length > 0) {
        const formatted = values.map((v) => `- ${v.slice(0, 200)}`).join("\n");
        return `[Active Memory recall (TEMPR) — ${values.length} relevant entries from prior sessions]\n${formatted}\n\n---\n\n`;
      }
      // Empty TEMPR result — fall through to FTS so we don't miss an
      // answer that FTS could still find (e.g. no embedder configured).
    } catch {
      // TEMPR crashed — fall through to FTS. Honest degradation.
    }
  } else if (opts.recallMode) {
    // M6 retrieval-mode path — gated on opts.recallMode.
    try {
      const result = await memoryStore.searchWithMode(opts.recallMode, query, { limit: 3 });
      const values = result.results
        .map((r) => (typeof r.content === "string" ? r.content : ""))
        .filter((v) => v.length > 0);
      if (values.length > 0) {
        const formatted = values.map((v) => `- ${v.slice(0, 200)}`).join("\n");
        return `[Active Memory recall (${opts.recallMode}) — ${values.length} relevant entries from prior sessions]\n${formatted}\n\n---\n\n`;
      }
      // Empty mode result — fall through to FTS.
    } catch {
      // Mode dispatch crashed — fall through to FTS. Honest degradation.
    }
  }

  // Default FTS5 path.
  return recallContextFtsDefault(query, memoryStore);
}

/**
 * Legacy FTS5 recall — extracted so the TEMPR/mode paths can fall back
 * to it without duplicating the logic. Kept exactly equivalent to the
 * pre-wire implementation so existing callers observe no change when
 * neither opt-in is set.
 */
function recallContextFtsDefault(query: string, memoryStore: MemoryStore): string | null {
  try {
    // MemoryStore.search() returns `readonly MemorySearchResult[]` where
    // each row is `{entry: MemoryEntry, score, snippet}` and the content
    // string lives at `entry.value`. Earlier versions of this recall
    // filter read `r.content` which silently rejected every row (Master
    // Plan V8 P0-5 — active recall always returned null). The guard
    // below is defensive: treat each row as possibly-unshaped, extract
    // entry.value honestly, and skip anything that doesn't provide a
    // string value.
    const search = (
      memoryStore as unknown as {
        search?: (q: string, limit: number) => ReadonlyArray<{ entry?: { value?: unknown } }>;
      }
    ).search;
    if (typeof search !== "function") return null;
    const results = search.call(memoryStore, query, 3) ?? [];
    if (results.length === 0) return null;
    const values: string[] = [];
    for (const r of results) {
      const value = r?.entry?.value;
      if (typeof value === "string" && value.length > 0) {
        values.push(value);
      }
    }
    if (values.length === 0) return null;
    const formatted = values.map((v) => `- ${v.slice(0, 200)}`).join("\n");
    return `[Active Memory recall — ${values.length} relevant entries from prior sessions]\n${formatted}\n\n---\n\n`;
  } catch {
    return null;
  }
}

// ── Engine ──────────────────────────────────────────────────

/**
 * Active Memory engine. Constructed once per runtime; preprocess()
 * runs before each user prompt to extract / recall in one synchronous
 * pass. Returns the classification + extracted observations + context
 * prefix the runtime should prepend to the next query.
 *
 * M4 + M6: `preprocessAsync()` is the async variant that supports
 * TEMPR 4-channel recall and named retrieval-modes via RecallOptions.
 * When both are off it behaves identically to `preprocess()`.
 */
export class ActiveMemoryEngine {
  constructor(private readonly memoryStore: MemoryStore | null) {}

  preprocess(userMessage: string, sessionId?: string): ActiveMemoryResult {
    const start = Date.now();
    const classification = classifyMessage(userMessage);
    const observations = extractObservations(userMessage, classification);

    // Write extracted observations to memory store synchronously. Done
    // before recall so a self-referential question can pick up its own
    // immediate context (rare but useful: "I prefer X. What did I just
    // say I prefer?").
    if (observations.length > 0 && this.memoryStore) {
      try {
        for (const obs of observations) {
          this.memoryStore.captureEvent(
            `active-memory-${obs.type}`,
            obs.content,
            "active-memory",
            sessionId ?? "active-memory",
          );
        }
      } catch {
        // Memory write failures must never block the main query.
      }
    }

    // Recall is question-only.
    let contextPrefix: string | null = null;
    if (classification === "question" && this.memoryStore) {
      const q = toFtsQuery(userMessage);
      if (q) contextPrefix = recallContextFtsDefault(q, this.memoryStore);
    }

    return {
      classification,
      observations,
      contextPrefix,
      durationMs: Date.now() - start,
    };
  }

  /**
   * Async variant: supports M4 TEMPR + M6 named retrieval-modes.
   * Returns an identical result shape as `preprocess()`, but routes
   * recall through the opt-in backend when flags are set. Write-path
   * behaviour (observation extraction + captureEvent) is unchanged.
   *
   * The runtime uses this when `config.useTempr` or `config.recallMode`
   * is set. When both are unset, callers should prefer the cheaper
   * synchronous `preprocess()` path.
   */
  async preprocessAsync(
    userMessage: string,
    sessionId?: string,
    recallOpts: RecallOptions = {},
  ): Promise<ActiveMemoryResult> {
    const start = Date.now();
    const classification = classifyMessage(userMessage);
    const observations = extractObservations(userMessage, classification);

    if (observations.length > 0 && this.memoryStore) {
      try {
        for (const obs of observations) {
          this.memoryStore.captureEvent(
            `active-memory-${obs.type}`,
            obs.content,
            "active-memory",
            sessionId ?? "active-memory",
          );
        }
      } catch {
        /* honest fallback: never block on write failure */
      }
    }

    const contextPrefix =
      classification === "question"
        ? await recallContextAsync(userMessage, this.memoryStore, recallOpts)
        : null;

    return {
      classification,
      observations,
      contextPrefix,
      durationMs: Date.now() - start,
    };
  }
}

/** Convenience factory for callers that want a default engine. */
export function createActiveMemoryEngine(memoryStore: MemoryStore | null): ActiveMemoryEngine {
  return new ActiveMemoryEngine(memoryStore);
}

// ── Enriched context-prefix (Round 63 Lane D) ──────────────────

export interface EnrichedContextOptions {
  /** Pre-classified user message — pass result of classifyMessage() to skip re-classification. */
  readonly classification?: MessageClass;
  /** Active Space (curated bundle). When supplied, folded signatures are injected. */
  readonly space?: Space;
  /** Source contents for the Space's files (caller fetches). */
  readonly spaceFiles?: ReadonlyArray<SpaceFile>;
  /** Whether to include core memory blocks (default: true). */
  readonly includeBlocks?: boolean;
  /** Budget overrides for the assembled context block. */
  readonly budget?: MemoryContextBudget;
  /**
   * When set, the result includes a `staticBudget` snapshot of the
   * workspace's bootstrap-file cost (WOTANN.md / identity.md / soul.md
   * / .wotann/rules/*). Useful for the TUI's "you've used X% of context
   * before this turn" meter — combine with `estimatedTokens` for the
   * full per-turn cost projection.
   */
  readonly workspaceRoot?: string;
  /** Max-context token cap for the static-budget fraction calc. */
  readonly maxContextTokens?: number;
}

export interface EnrichedContextResult {
  /**
   * Full enriched context block (block memory + folded space + recall hits)
   * ready for prompt injection. Empty string when no layer contributes
   * anything.
   */
  readonly contextPrefix: string;
  /** Estimated token cost for the rendered block (chars / 4). */
  readonly estimatedTokens: number;
  /** Layers that contributed at least one byte. */
  readonly layers: readonly ("blocks" | "folded" | "hits")[];
  /** Whether any layer was truncated by its budget. */
  readonly truncated: boolean;
  /**
   * When `workspaceRoot` was supplied: snapshot of the static prompt-
   * file budget so the caller can render "static + dynamic = total
   * cost projection" without a second walk. Undefined otherwise.
   */
  readonly staticBudget?: ContextBudgetEstimate;
}

/**
 * Round 63 Lane D — single entrypoint that combines active-memory recall
 * with the broader memory pipeline (block memory + folded space). Callers
 * pass the user message; the engine pulls recall hits, then composes
 * everything via `buildMemoryContext()`.
 *
 * Distinct from `preprocess()`: this method does NOT write observations,
 * does NOT mutate state. Pure read + render. Use it when you've already
 * called preprocess() (or chose not to) and just want the assembled
 * memory pack.
 *
 * QB#3 honest stub: returns empty string when no layer fires. Never
 * fabricates a `<memory_context>` block from nothing.
 */
export function buildEnrichedContextPrefix(
  userMessage: string,
  memoryStore: MemoryStore | null,
  options: EnrichedContextOptions = {},
): EnrichedContextResult {
  const classification = options.classification ?? classifyMessage(userMessage);

  // Recall hits — only for questions. Same gate as preprocess().
  const memoryHits: MemoryHit[] = [];
  if (classification === "question" && memoryStore) {
    try {
      const q = toFtsQuery(userMessage);
      if (q) {
        const search = (
          memoryStore as unknown as {
            search?: (
              q: string,
              limit: number,
            ) => ReadonlyArray<{
              entry?: { id?: unknown; key?: unknown; value?: unknown };
              score?: unknown;
            }>;
          }
        ).search;
        if (typeof search === "function") {
          const results = search.call(memoryStore, q, 5) ?? [];
          for (const r of results) {
            const id = r?.entry?.id;
            const key = r?.entry?.key;
            const value = r?.entry?.value;
            if (typeof id === "string" && typeof key === "string" && typeof value === "string") {
              memoryHits.push({
                id,
                key,
                value,
                score: typeof r.score === "number" ? r.score : undefined,
              });
            }
          }
        }
      }
    } catch {
      /* honest refusal: recall must never break the assembly */
    }
  }

  const includeBlocks = options.includeBlocks !== false;
  const buildResult = buildMemoryContext(
    {
      ...(options.space !== undefined ? { space: options.space } : {}),
      ...(options.spaceFiles !== undefined ? { spaceFiles: options.spaceFiles } : {}),
      memoryHits,
      includeBlocks,
    },
    options.budget ?? {},
  );

  // Optional static-budget snapshot — wires the budget-estimator into
  // the same pipeline so a TUI/iOS/Desktop caller can show pre-turn
  // and per-turn cost in one round-trip.
  let staticBudget: ContextBudgetEstimate | undefined;
  if (options.workspaceRoot) {
    try {
      staticBudget = estimateContextBudget({
        workspaceRoot: options.workspaceRoot,
        ...(options.maxContextTokens !== undefined
          ? { maxContextTokens: options.maxContextTokens }
          : {}),
      });
    } catch {
      /* honest refusal: estimator failure must never break recall */
    }
  }

  return {
    contextPrefix: buildResult.rendered,
    estimatedTokens: buildResult.estimatedTokens,
    layers: buildResult.layers,
    truncated: buildResult.truncated,
    ...(staticBudget !== undefined ? { staticBudget } : {}),
  };
}

/**
 * LLMFlow registry — tag every LLM call site by purpose.
 *
 * MOTIVATION
 *
 * WOTANN currently tracks "$/provider" via `src/telemetry/cost-tracker.ts`
 * but cannot answer "what fraction of cost is going to context
 * compression vs primary chat vs memory updates?" because the
 * provider call sites don't carry an operation-purpose tag. This
 * tag is what lets dashboards group cost / latency / errors by the
 * AGENT INTENT, not just the model identity.
 *
 * Inspired by onyx's `LLMFlow` StrEnum (commit c1d4b30). Same idea:
 * a small registry of canonical purpose tags + a sentinel for any
 * untagged call site so we can spot under-instrumented paths.
 *
 * USAGE PATTERN (when threading into call sites)
 *
 *   // Before:
 *   const r = await provider.complete({ messages, model });
 *
 *   // After:
 *   const r = await provider.complete({ messages, model, flow: LLMFlow.MEMORY_UPDATE });
 *
 * The cost-tracker adds `flow` to its event row; dashboards group
 * by `flow` to surface "where the spend is going."
 *
 * INTEGRATION (queued — this commit ships the enum + helpers only)
 *
 * - src/telemetry/cost-tracker.ts: accept `flow` on record(), persist.
 * - src/providers/router.ts / arbitrage.ts / parallel-search.ts:
 *   pass `flow` from caller through to the provider adapter.
 * - Cost dashboards (TUI/Desktop/iOS): pivot by flow.
 */

// ── Canonical flow names ───────────────────────────────────

export const LLMFlow = Object.freeze({
  /** Primary user-facing chat turn. */
  CHAT_RESPONSE: "chat_response",
  /** Streaming completion-prefill bridge. */
  PREFILL_CONTINUATION: "prefill_continuation",

  /** Auto-name a fresh chat session from its first user message. */
  CHAT_SESSION_NAMING: "chat_session_naming",

  /** Compress a long conversation into a shorter system block. */
  CONTEXT_COMPRESSION: "context_compression",
  /** Folded-context summarizer over file-read snippets. */
  CONTEXT_FOLD: "context_fold",
  /** Compaction-snapshot synthesis at /compact boundaries. */
  COMPACT_SNAPSHOT: "compact_snapshot",

  /** Memory-write reasoning (mem0-add-only's "should I save this?"). */
  MEMORY_UPDATE: "memory_update",
  /** Memory-read reasoning (which entries are relevant?). */
  MEMORY_RETRIEVAL: "memory_retrieval",
  /** Reflector / nightly memory consolidation. */
  MEMORY_CONSOLIDATE: "memory_consolidate",

  /** Semantic-query rephrase before retrieval. */
  SEMANTIC_QUERY_REPHRASE: "semantic_query_rephrase",
  /** Intent classifier on raw user input. */
  INTENT_CLASSIFICATION: "intent_classification",
  /** Embedding model invocations (single doc / single query). */
  EMBED_QUERY: "embed_query",
  EMBED_CHUNK: "embed_chunk",
  /** Cross-encoder rerank over an initial candidate set. */
  RERANK: "rerank",

  /** Critic / verifier passes (judge model, dual-persona reviewer). */
  CRITIC_REVIEW: "critic_review",
  REFLECTOR: "reflector",
  /** Parallel exploration (codemaps, parallel-search). */
  PARALLEL_SEARCH: "parallel_search",

  /** Tool-call argument repair (forgecode techniques). */
  TOOL_CALL_REPAIR: "tool_call_repair",
  /** Architect/editor split (architect-editor.ts). */
  ARCHITECT_PLAN: "architect_plan",
  EDITOR_APPLY: "editor_apply",

  /** Sentinel for any untagged caller. Counts of UNTAGGED_INVOKE
   *  in the cost-tracker are a leading indicator of
   *  under-instrumented sites (and where the next thread-through
   *  effort should land). */
  UNTAGGED_INVOKE: "untagged_invoke",
  UNTAGGED_STREAM: "untagged_stream",
} as const);

export type LLMFlowName = (typeof LLMFlow)[keyof typeof LLMFlow];

/** Subset reachable from `LLMFlow.*`. Stable for switch-narrowing. */
export const ALL_LLM_FLOWS: ReadonlyArray<LLMFlowName> = Object.freeze(
  Object.values(LLMFlow) as LLMFlowName[],
);

// ── Wrapper: ensure every call site has SOME flow tag ─────

/**
 * Coerce an unknown user-supplied string into a known LLMFlow, or
 * fall back to the `untagged` sentinel. Lets callers accept untyped
 * config / RPC input without dropping the audit trail.
 */
export function coerceFlow(
  raw: string | undefined,
  defaultFlow: LLMFlowName = LLMFlow.UNTAGGED_INVOKE,
): LLMFlowName {
  if (typeof raw !== "string" || raw.length === 0) return defaultFlow;
  return ALL_LLM_FLOWS.includes(raw as LLMFlowName) ? (raw as LLMFlowName) : defaultFlow;
}

/**
 * Wrap a provider call so the flow tag is enforced at the call
 * site and the cost-tracker (when wired) sees the canonical name.
 *
 * Concretely just an identity function on the call's promise — the
 * value is in the type-system: callers can't forget the `flow`
 * argument because TypeScript requires it.
 */
export async function withFlow<T>(flow: LLMFlowName, fn: () => Promise<T>): Promise<T> {
  void flow; // tag is read by callers via getCurrentFlow() once cost-tracker is wired
  return await fn();
}

// ── Group classifier ──────────────────────────────────────

/**
 * Bucket flows into 3 cost-attribution groups. Useful for the
 * "% of spend by group" dashboard pivot before per-flow drilldown.
 */
export function flowGroup(flow: LLMFlowName): "primary" | "support" | "background" {
  switch (flow) {
    case LLMFlow.CHAT_RESPONSE:
    case LLMFlow.PREFILL_CONTINUATION:
      return "primary";

    case LLMFlow.CONTEXT_COMPRESSION:
    case LLMFlow.CONTEXT_FOLD:
    case LLMFlow.COMPACT_SNAPSHOT:
    case LLMFlow.SEMANTIC_QUERY_REPHRASE:
    case LLMFlow.INTENT_CLASSIFICATION:
    case LLMFlow.RERANK:
    case LLMFlow.CRITIC_REVIEW:
    case LLMFlow.REFLECTOR:
    case LLMFlow.TOOL_CALL_REPAIR:
    case LLMFlow.ARCHITECT_PLAN:
    case LLMFlow.EDITOR_APPLY:
    case LLMFlow.PARALLEL_SEARCH:
      return "support";

    case LLMFlow.MEMORY_UPDATE:
    case LLMFlow.MEMORY_RETRIEVAL:
    case LLMFlow.MEMORY_CONSOLIDATE:
    case LLMFlow.EMBED_QUERY:
    case LLMFlow.EMBED_CHUNK:
    case LLMFlow.CHAT_SESSION_NAMING:
    case LLMFlow.UNTAGGED_INVOKE:
    case LLMFlow.UNTAGGED_STREAM:
      return "background";
  }
  // Exhaustive — TS narrows to never; any new flow is forced to
  // pick a bucket explicitly.
  const _exhaustive: never = flow;
  void _exhaustive;
  return "background";
}

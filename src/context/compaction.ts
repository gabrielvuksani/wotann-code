/**
 * Context window management with 5 compaction strategies.
 * Reduces context while preserving essential information.
 *
 * Structured summary template inspired by hermes-agent's context_compressor.py:
 *   Goal, Progress, Decisions, Files Modified, Next Steps.
 * Iterative update: when a previous summary exists, merge new info
 * instead of creating a fresh summary from scratch.
 */

import { shouldCompact as shouldCompactByFloor, floorFor } from "./compaction-floor.js";

/**
 * Decide whether to auto-compact, gated by the per-model floor from
 * `compaction-floor.ts`. Pure wrapper — when the floor isn't crossed
 * the answer is always `false` regardless of any pressure-based plan;
 * once crossed, the original `needed` decision passes through.
 *
 * Manual `/compact` MUST NOT call this helper — it should bypass the
 * floor entirely (explicit user agency).
 *
 * Wire site: src/core/runtime.ts auto-compaction gate (V9 follow-up).
 * The runtime should compose this on top of `contextIntelligence.shouldCompact()`
 * so V4-class models (Claude Opus 4.7, Sonnet 4.6) don't burn their
 * 1M-window prefix cache on tiny reclaim sweeps.
 *
 * @param needed       Result of the pressure-based trigger (e.g.
 *                     `contextIntelligence.shouldCompact().needed`).
 * @param tokensUsed   Current total token count across all zones.
 * @param threshold    Token threshold the engine wants to honor once the
 *                     floor is crossed. Pass the engine's existing trigger
 *                     threshold here (raw token count, not a percentage).
 * @param provider     Model identifier (e.g. "claude-opus-4-7"). Optional
 *                     — unknown models fall back to the `default` floor.
 * @param totalBudget  Optional total token budget for the session. When
 *                     provided, the effective floor is capped at
 *                     `0.5 * totalBudget` so tiny windows (tests, mocked
 *                     sessions) don't get stuck at the absolute 500K floor.
 *                     Production sessions with 1M-token windows are
 *                     unaffected (cap of 500K = the actual floor).
 */
export function shouldAutoCompactWithFloor(
  needed: boolean,
  tokensUsed: number,
  threshold: number,
  provider?: string,
  totalBudget?: number,
): boolean {
  if (!needed) return false;
  // Cap the floor relative to the total budget so tiny windows still
  // get compaction. The 0.5 ratio keeps the floor below the typical
  // 0.5 threshold so the floor doesn't accidentally short-circuit
  // compaction at the same level it should fire.
  if (totalBudget !== undefined && totalBudget > 0) {
    const cappedFloor = Math.floor(totalBudget * 0.5);
    const providerFloor = floorFor(provider);
    const effectiveFloor = Math.min(providerFloor, cappedFloor);
    if (tokensUsed < effectiveFloor) return false;
    return tokensUsed >= threshold;
  }
  return shouldCompactByFloor(tokensUsed, { threshold, provider });
}

/** Re-export the floor lookup for callers that want telemetry / UI display. */
export { floorFor as compactionFloorFor };

export type CompactionStrategy =
  | "summarize"
  | "evict-oldest"
  | "evict-by-type"
  | "offload-to-disk"
  | "hybrid"
  | "branch-summary";

export interface CompactionResult {
  readonly strategy: CompactionStrategy;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly reduction: number;
  readonly evictedCount: number;
}

interface Message {
  readonly role: string;
  readonly content: string;
  readonly timestamp: number;
  readonly type?: string;
  readonly important?: boolean;
}

/** Prefix used to detect existing structured summaries. */
const SUMMARY_HEADER = "## Conversation Summary";

/**
 * Estimate token count (rough: ~4 chars per token).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Build a structured summary prompt for the given conversation slice.
 *
 * When `existingSummary` is provided, the prompt asks the LLM to UPDATE
 * the existing summary with new information rather than starting fresh.
 * This follows the hermes-agent pattern of iterative summary refinement
 * across multiple compactions.
 */
export function buildStructuredSummaryPrompt(
  messagesToSummarize: string,
  startIdx: number,
  endIdx: number,
  existingSummary?: string,
): string {
  const template = `## Conversation Summary (Turns ${startIdx}-${endIdx})
**Goal**: [one sentence - what the user is trying to achieve]
**Progress**: [2-3 bullet points of what's been accomplished]
**Decisions**: [key architectural/design decisions made, if any]
**Files Modified**: [comma-separated list of file paths touched]
**Next Steps**: [1-2 sentences of what should happen next]`;

  if (existingSummary) {
    return `You are updating an existing context compaction summary. A previous compaction produced the summary below. New conversation turns have occurred since then and need to be incorporated.

PREVIOUS SUMMARY:
${existingSummary}

NEW TURNS TO INCORPORATE:
${messagesToSummarize}

Update the summary into this EXACT structure. PRESERVE all existing information that is still relevant. ADD new progress, decisions, and files. Remove information only if it is clearly obsolete.

${template}

Be specific — include file paths, command outputs, error messages, and concrete values rather than vague descriptions.`;
  }

  return `Summarize the following conversation turns into this EXACT structure:

${template}

Conversation to summarize:
${messagesToSummarize}`;
}

/**
 * Serialize messages into labeled text for the summarizer.
 * Includes role, content, and type annotations so the summary
 * can capture tool calls, file edits, and decisions.
 */
function serializeMessagesForSummary(messages: readonly Message[]): string {
  return messages
    .map((m) => {
      const typeTag = m.type ? ` (${m.type})` : "";
      return `[${m.role.toUpperCase()}${typeTag}]: ${m.content}`;
    })
    .join("\n\n");
}

/**
 * Detect whether a message contains a previous structured summary.
 */
function isStructuredSummary(message: Message): boolean {
  return message.content.startsWith(SUMMARY_HEADER) || message.content.includes(SUMMARY_HEADER);
}

/**
 * Extract an existing structured summary from the message list, if present.
 * Returns the summary text or undefined if none found.
 */
function extractExistingSummary(messages: readonly Message[]): string | undefined {
  // Check the first few messages (system + possible summary injection)
  const searchRange = Math.min(messages.length, 5);
  for (let i = 0; i < searchRange; i++) {
    const msg = messages[i];
    if (msg && isStructuredSummary(msg)) {
      return msg.content;
    }
  }
  return undefined;
}

/**
 * Evict oldest messages, keeping system and recent messages.
 */
export function evictOldest(
  messages: readonly Message[],
  targetTokens: number,
): readonly Message[] {
  let totalTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  if (totalTokens <= targetTokens) return messages;

  const result = [...messages];
  // Never evict first (system) or last 5 messages
  const protectedEnd = result.length - 5;

  for (let i = 1; i < protectedEnd && totalTokens > targetTokens; i++) {
    const msg = result[i];
    if (msg && !msg.important) {
      totalTokens -= estimateTokens(msg.content);
      result.splice(i, 1);
      i--;
    }
  }

  return result;
}

/**
 * Evict by type — remove tool results first, then assistant explanations.
 */
export function evictByType(
  messages: readonly Message[],
  targetTokens: number,
): readonly Message[] {
  let totalTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  if (totalTokens <= targetTokens) return messages;

  // Priority order for eviction: tool results -> tool calls -> assistant -> user
  const evictionOrder = ["tool", "assistant"];
  const result = [...messages];

  for (const type of evictionOrder) {
    for (let i = result.length - 6; i >= 1 && totalTokens > targetTokens; i--) {
      const msg = result[i];
      if (msg?.role === type && !msg.important) {
        totalTokens -= estimateTokens(msg.content);
        result.splice(i, 1);
      }
    }
  }

  return result;
}

/**
 * Summarize older messages into a single structured summary message.
 *
 * Uses a structured template (Goal, Progress, Decisions, Files, Next Steps)
 * inspired by hermes-agent's context_compressor.py. When a previous summary
 * exists in the conversation, produces an iterative update prompt so the
 * summaryFn can merge new information into the existing summary rather
 * than starting from scratch.
 *
 * The `summaryFn` callback receives the full structured prompt (including
 * the template and any existing summary context) as a single string argument.
 */
export function summarizeOlder(
  messages: readonly Message[],
  summaryFn: (prompt: string) => string,
  keepRecentCount: number = 10,
): readonly Message[] {
  if (messages.length <= keepRecentCount + 1) return messages;

  const system = messages[0];
  const startIdx = 1;
  const endIdx = messages.length - keepRecentCount;
  const older = messages.slice(startIdx, endIdx);
  const recent = messages.slice(endIdx);

  // Check for an existing structured summary to enable iterative updates
  const existingSummary = extractExistingSummary(messages);

  // Serialize messages and build the structured prompt
  const serialized = serializeMessagesForSummary(older);
  const structuredPrompt = buildStructuredSummaryPrompt(
    serialized,
    startIdx,
    endIdx,
    existingSummary,
  );

  // Pass the structured prompt to the callback
  const summary = summaryFn(structuredPrompt);
  const summaryMessage: Message = {
    role: "system",
    content: summary,
    timestamp: Date.now(),
    type: "summary",
  };

  return system ? [system, summaryMessage, ...recent] : [summaryMessage, ...recent];
}

/**
 * Hybrid strategy: summarize old, evict tool results, keep recent.
 */
export function compactHybrid(
  messages: readonly Message[],
  targetTokens: number,
  summaryFn: (prompt: string) => string,
): CompactionResult {
  const tokensBefore = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

  // Step 1: Summarize older messages with structured template
  let compacted = summarizeOlder(messages, summaryFn, 15);

  // Step 2: Evict tool results if still over budget
  let currentTokens = compacted.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  if (currentTokens > targetTokens) {
    compacted = evictByType(compacted, targetTokens);
  }

  // Step 3: Evict oldest if still over
  currentTokens = compacted.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  if (currentTokens > targetTokens) {
    compacted = evictOldest(compacted, targetTokens);
  }

  const tokensAfter = compacted.reduce((sum, m) => sum + estimateTokens(m.content), 0);

  return {
    strategy: "hybrid",
    tokensBefore,
    tokensAfter,
    reduction: tokensBefore > 0 ? (tokensBefore - tokensAfter) / tokensBefore : 0,
    evictedCount: messages.length - compacted.length,
  };
}

/**
 * Branch-summary strategy (port from pi-mono): split history at
 * tool-call boundaries, summarize each branch independently, replace
 * the older portion with the merged branch summaries. Preserves
 * tool-call granularity that linear summarization averages away in
 * tool-heavy debug sessions.
 *
 * Implementation: delegates to branch-summarization.ts (the pure
 * algorithm) and folds the merged summary into a single system-role
 * message at the head of the kept tail.
 */
export async function compactBranchSummary(
  messages: readonly Message[],
  summarizeFn: (prompt: string) => Promise<string>,
  options: { readonly keepRecent?: number; readonly concurrency?: number } = {},
): Promise<CompactionResult> {
  const { compactByBranchSummarization } = await import("./branch-summarization.js");
  const tokensBefore = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  const keepRecent = Math.max(0, options.keepRecent ?? 10);
  const splitAt = Math.max(0, messages.length - keepRecent);
  const older = messages.slice(0, splitAt);
  const recent = messages.slice(splitAt);

  if (older.length === 0) {
    return {
      strategy: "branch-summary",
      tokensBefore,
      tokensAfter: tokensBefore,
      reduction: 0,
      evictedCount: 0,
    };
  }

  const merged = await compactByBranchSummarization(
    older.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: m.timestamp,
      ...(m.type !== undefined ? { type: m.type } : {}),
    })),
    summarizeFn,
    options.concurrency ? { concurrency: options.concurrency } : {},
  );

  const summaryMessage: Message = {
    role: "system",
    content: `${SUMMARY_HEADER} (branch-summary, replaced ${older.length} turns)\n${merged}`,
    timestamp: older[0]?.timestamp ?? Date.now(),
    type: "summary",
  };
  const compacted: readonly Message[] = [summaryMessage, ...recent];
  const tokensAfter = compacted.reduce((sum, m) => sum + estimateTokens(m.content), 0);

  return {
    strategy: "branch-summary",
    tokensBefore,
    tokensAfter,
    reduction: tokensBefore > 0 ? (tokensBefore - tokensAfter) / tokensBefore : 0,
    evictedCount: older.length - 1,
  };
}

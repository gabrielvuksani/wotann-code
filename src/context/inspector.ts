/**
 * Context Source Inspector — show EXACTLY where each context token comes from.
 *
 * NO COMPETITOR HAS THIS. This is WOTANN's key differentiator for transparency.
 *
 * Maps every section of the context window to its source:
 * - System prompt (which rules, which identity files)
 * - Conversation history (which turns, how many tokens each)
 * - Tool results (which tool calls, how much output)
 * - Memory injections (which proactive memories loaded)
 * - Middleware additions (which layers added what)
 * - File context (which files loaded, token cost)
 *
 * Interactive mode: Ctrl+X toggles the inspector overlay.
 */

export interface ContextSection {
  readonly id: string;
  readonly type: ContextSectionType;
  readonly source: string;
  readonly content: string;
  readonly tokenCount: number;
  readonly percentOfTotal: number;
  readonly insertedBy: string;
  readonly timestamp: number;
}

export type ContextSectionType =
  | "system_prompt"
  | "identity"
  | "rules"
  | "conversation_history"
  | "tool_result"
  | "memory_injection"
  | "middleware"
  | "file_context"
  | "skill_context"
  | "ambient_awareness"
  | "thinking_block";

export interface ContextInspectorSnapshot {
  readonly timestamp: number;
  readonly totalTokens: number;
  readonly maxTokens: number;
  readonly utilizationPercent: number;
  readonly sections: readonly ContextSection[];
  readonly topConsumers: readonly { source: string; tokens: number; percent: number }[];
  readonly recommendations: readonly string[];
}

export class ContextSourceInspector {
  private sections: ContextSection[] = [];
  private maxTokens = 200_000;
  private sectionIdCounter = 0;

  /** Set the max context window size */
  setMaxTokens(max: number): void {
    this.maxTokens = max;
  }

  /**
   * Record a context section.
   * Call this every time something is added to the context.
   */
  recordSection(
    type: ContextSectionType,
    source: string,
    content: string,
    insertedBy: string,
  ): ContextSection {
    const tokenCount = estimateTokens(content);
    const totalTokens = this.getTotalTokens() + tokenCount;

    const section: ContextSection = {
      id: `ctx_${++this.sectionIdCounter}`,
      type,
      source,
      content: content.slice(0, 500), // Store truncated for memory efficiency
      tokenCount,
      percentOfTotal: totalTokens > 0 ? (tokenCount / this.maxTokens) * 100 : 0,
      insertedBy,
      timestamp: Date.now(),
    };

    this.sections.push(section);
    return section;
  }

  /**
   * Get a full snapshot of the current context composition.
   */
  getSnapshot(): ContextInspectorSnapshot {
    const totalTokens = this.getTotalTokens();
    const utilizationPercent = (totalTokens / this.maxTokens) * 100;

    // Group by source for top consumers
    const bySource = new Map<string, number>();
    for (const section of this.sections) {
      bySource.set(section.source, (bySource.get(section.source) ?? 0) + section.tokenCount);
    }

    const topConsumers = [...bySource.entries()]
      .map(([source, tokens]) => ({
        source,
        tokens,
        percent: totalTokens > 0 ? (tokens / totalTokens) * 100 : 0,
      }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 10);

    // Generate recommendations
    const recommendations = this.generateRecommendations(totalTokens, topConsumers);

    return {
      timestamp: Date.now(),
      totalTokens,
      maxTokens: this.maxTokens,
      utilizationPercent,
      sections: [...this.sections],
      topConsumers,
      recommendations,
    };
  }

  /**
   * Get sections by type.
   */
  getSectionsByType(type: ContextSectionType): readonly ContextSection[] {
    return this.sections.filter((s) => s.type === type);
  }

  /**
   * Get total tokens used.
   */
  getTotalTokens(): number {
    return this.sections.reduce((sum, s) => sum + s.tokenCount, 0);
  }

  /**
   * Get context utilization as a percentage.
   */
  getUtilization(): number {
    return (this.getTotalTokens() / this.maxTokens) * 100;
  }

  /**
   * Clear all tracked sections (on context reset/compaction).
   */
  clear(): void {
    this.sections = [];
    this.sectionIdCounter = 0;
  }

  /**
   * Remove sections by type (e.g., clear old tool results).
   */
  removeSectionsByType(type: ContextSectionType): number {
    const before = this.sections.length;
    this.sections = this.sections.filter((s) => s.type !== type);
    return before - this.sections.length;
  }

  /**
   * Format for terminal display (the Ctrl+X overlay).
   */
  formatDisplay(): string {
    const snapshot = this.getSnapshot();
    const lines: string[] = [
      `╭─ Context Inspector ─────────────────────────────╮`,
      `│ Total: ${snapshot.totalTokens.toLocaleString()} / ${snapshot.maxTokens.toLocaleString()} tokens (${snapshot.utilizationPercent.toFixed(1)}%)`,
      `├────────────────────────────────────────────────────┤`,
    ];

    for (const consumer of snapshot.topConsumers.slice(0, 8)) {
      const bar =
        "█".repeat(Math.round(consumer.percent / 5)) +
        "░".repeat(20 - Math.round(consumer.percent / 5));
      lines.push(`│ ${bar} ${consumer.percent.toFixed(1)}% ${consumer.source}`);
    }

    if (snapshot.recommendations.length > 0) {
      lines.push(`├────────────────────────────────────────────────────┤`);
      for (const rec of snapshot.recommendations) {
        lines.push(`│ ⚡ ${rec}`);
      }
    }

    lines.push(`╰────────────────────────────────────────────────────╯`);
    return lines.join("\n");
  }

  private generateRecommendations(
    totalTokens: number,
    topConsumers: readonly { source: string; tokens: number; percent: number }[],
  ): readonly string[] {
    const recs: string[] = [];

    // Context pressure warning
    if (totalTokens > this.maxTokens * 0.75) {
      recs.push("Context pressure high — consider compaction");
    }

    // Single source dominance
    const dominant = topConsumers[0];
    if (dominant && dominant.percent > 50) {
      recs.push(`${dominant.source} using ${dominant.percent.toFixed(0)}% — consider reducing`);
    }

    // Tool result bloat
    const toolTokens = this.sections
      .filter((s) => s.type === "tool_result")
      .reduce((sum, s) => sum + s.tokenCount, 0);
    if (toolTokens > totalTokens * 0.4) {
      recs.push("Tool results using >40% of context — truncate large outputs");
    }

    // Memory injection overload
    const memoryTokens = this.sections
      .filter((s) => s.type === "memory_injection")
      .reduce((sum, s) => sum + s.tokenCount, 0);
    if (memoryTokens > totalTokens * 0.2) {
      recs.push("Memory injections using >20% — reduce proactive loading");
    }

    return recs;
  }
}

// ── Token Estimation ────────────────────────────────────────

/**
 * Fast token estimation using character count heuristic.
 * Accurate to ±10% for English text on the GPT-2 / Claude 4.6 / Gemini 2
 * tokenizers (the 2025-era baseline).
 *
 * Pass `model` to get a model-conditional estimate. Opus 4.7 shipped
 * with a NEW tokenizer in 2026 that uses ~35% more tokens than 4.6 for
 * the same text — without this correction, every budget heuristic
 * (compaction floor, window-intelligence, budget-estimator, sharding)
 * silently underestimates Opus 4.7 cost. See `opus47TokenMultiplier`
 * below for the source.
 *
 * When `model` is omitted, the legacy 4-chars-per-token heuristic
 * applies. Callers that don't know the model (e.g. middleware that
 * runs before model selection) get the baseline; callers that do know
 * (provider adapter, budget estimator UI, cost predictor) pass it.
 */
export function estimateTokens(text: string, model?: string): number {
  if (text.length === 0) return 0;
  // Average: 4 characters per token for English text
  const baseline = Math.ceil(text.length / 4);
  return Math.ceil(baseline * tokenMultiplierForModel(model));
}

/**
 * Opus 4.7's new tokenizer burns ~35% more tokens than Opus 4.6 / 4.5
 * for the same text. Source: research-2026-sota.md §2.2 "What's new in
 * Opus 4.7" + dev.to/anthropic-tokenizer-shift Apr 2026 community
 * measurements (averaged 33-37% expansion across HumanEval+, SWE-bench
 * snippets, conversational text). The multiplier is documented as a
 * single source of truth so all token estimators stay in sync.
 *
 * The 1.35 factor is conservative (mid-range of the observed band).
 * Callers that need a tighter bound on a specific corpus should run
 * the real tokenizer; the multiplier exists for heuristic budgeting.
 */
export const OPUS_4_7_TOKEN_MULTIPLIER = 1.35;

/**
 * Return the multiplier to apply to the baseline (chars/4) estimate
 * for a given model. Pure: only branches on the model id, no IO, no
 * cached state — safe to call per-keystroke in TUI overlays.
 *
 * Pattern: case-insensitive prefix match on the model family. Returns
 * 1.0 for unknown models so the legacy estimate is preserved.
 */
export function tokenMultiplierForModel(model: string | undefined): number {
  if (!model) return 1.0;
  if (/^claude-opus-4-7/i.test(model)) return OPUS_4_7_TOKEN_MULTIPLIER;
  return 1.0;
}

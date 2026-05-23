/**
 * Token Spy — live traffic monitor for provider token usage.
 */

import type { StreamChunk } from "../providers/types.js";

export interface TokenSpyEvent {
  readonly timestampMs: number;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly source: "usage" | "tokensUsed" | "estimate";
}

export interface TokenSpySummary {
  readonly events: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly byProvider: Readonly<Record<string, number>>;
  readonly byModel: Readonly<Record<string, number>>;
}

export interface TokenSpyConfig {
  readonly maxEvents?: number;
  readonly alertThresholdTokens?: number;
  readonly now?: () => number;
  readonly onAlert?: (message: string, event: TokenSpyEvent) => void;
}

export interface TokenSpy {
  readonly recordChunk: (chunk: StreamChunk) => TokenSpyEvent | null;
  readonly recordUsage: (event: Omit<TokenSpyEvent, "timestampMs" | "source">) => TokenSpyEvent;
  readonly snapshot: () => readonly TokenSpyEvent[];
  readonly summary: () => TokenSpySummary;
  readonly reset: () => void;
}

export function createTokenSpy(config: TokenSpyConfig = {}): TokenSpy {
  const maxEvents = Math.max(1, config.maxEvents ?? 1000);
  const threshold = Math.max(0, config.alertThresholdTokens ?? 0);
  const now = config.now ?? (() => Date.now());
  const events: TokenSpyEvent[] = [];

  function push(event: TokenSpyEvent): TokenSpyEvent {
    events.push(event);
    if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
    if (threshold > 0 && event.totalTokens >= threshold) {
      config.onAlert?.(
        `Token Spy alert: ${event.provider}/${event.model} used ${event.totalTokens} tokens`,
        event,
      );
    }
    return event;
  }

  function recordChunk(chunk: StreamChunk): TokenSpyEvent | null {
    if (chunk.type !== "done") return null;
    const provider = chunk.provider ?? "unknown";
    const model = chunk.model ?? "unknown";
    if (chunk.usage) {
      return push({
        timestampMs: now(),
        provider,
        model,
        inputTokens: chunk.usage.inputTokens,
        outputTokens: chunk.usage.outputTokens,
        totalTokens:
          chunk.usage.inputTokens +
          chunk.usage.outputTokens +
          (chunk.usage.cacheReadTokens ?? 0) +
          (chunk.usage.cacheWriteTokens ?? 0),
        source: "usage",
      });
    }
    if (typeof chunk.tokensUsed === "number") {
      const inputTokens = Math.floor(chunk.tokensUsed / 2);
      return push({
        timestampMs: now(),
        provider,
        model,
        inputTokens,
        outputTokens: chunk.tokensUsed - inputTokens,
        totalTokens: chunk.tokensUsed,
        source: "tokensUsed",
      });
    }
    return null;
  }

  function recordUsage(event: Omit<TokenSpyEvent, "timestampMs" | "source">): TokenSpyEvent {
    return push({ ...event, timestampMs: now(), source: "estimate" });
  }

  function summary(): TokenSpySummary {
    const byProvider: Record<string, number> = {};
    const byModel: Record<string, number> = {};
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    for (const event of events) {
      inputTokens += event.inputTokens;
      outputTokens += event.outputTokens;
      totalTokens += event.totalTokens;
      byProvider[event.provider] = (byProvider[event.provider] ?? 0) + event.totalTokens;
      byModel[event.model] = (byModel[event.model] ?? 0) + event.totalTokens;
    }
    return { events: events.length, inputTokens, outputTokens, totalTokens, byProvider, byModel };
  }

  return {
    recordChunk,
    recordUsage,
    snapshot: () => [...events],
    summary,
    reset: () => {
      events.length = 0;
    },
  };
}

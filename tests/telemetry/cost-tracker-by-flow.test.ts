/**
 * Wave A3.1 — CostTracker.byFlow() group-by-flow accessor tests.
 *
 * Pins down the contract:
 *   - byFlow() groups spans by their LLMFlow tag
 *   - Each group reports correct {spans, cost, tokens}
 *   - Untagged record() calls land in UNTAGGED_INVOKE (QB #3 honest stub)
 *   - recordTurn(flow) threads the tag end-to-end
 *   - Returned Map is a fresh copy (immutable per QB #7)
 *
 * BILLING TEST — uses literal model ids because the cost numbers in the
 * assertions key off COST_TABLE entries (sonnet-4-7 has known rates). A
 * tier-resolver would defeat the test: the per-token rate IS the
 * assertion. Wave DH-3 keeps these literals intentionally.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { CostTracker } from "../../src/telemetry/cost-tracker.js";
import { LLMFlow } from "../../src/intelligence/llm-flows.js";

describe("CostTracker.byFlow() — group spans by LLMFlow", () => {
  let tracker: CostTracker;

  beforeEach(() => {
    tracker = new CostTracker();
  });

  it("returns an empty map when no spans recorded", () => {
    const groups = tracker.byFlow();
    expect(groups.size).toBe(0);
  });

  it("groups spans by flow tag with correct {spans, cost, tokens}", () => {
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      1000,
      500,
      undefined,
      LLMFlow.CHAT_RESPONSE,
    );
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      2000,
      1000,
      undefined,
      LLMFlow.CHAT_RESPONSE,
    );
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      500,
      250,
      undefined,
      LLMFlow.CRITIC_REVIEW,
    );

    const groups = tracker.byFlow();

    expect(groups.size).toBe(2);
    const chat = groups.get(LLMFlow.CHAT_RESPONSE);
    const critic = groups.get(LLMFlow.CRITIC_REVIEW);

    expect(chat).toBeDefined();
    expect(critic).toBeDefined();
    expect(chat?.spans).toBe(2);
    expect(critic?.spans).toBe(1);
    // Tokens = sum of inputs + outputs across spans.
    expect(chat?.tokens).toBe(1000 + 500 + 2000 + 1000);
    expect(critic?.tokens).toBe(500 + 250);
    // Sonnet rates: $0.003/1K input + $0.015/1K output = 0.003 + 0.0075 per span1
    // chat span1: 1000 in + 500 out = 0.003 + 0.0075 = 0.0105
    // chat span2: 2000 in + 1000 out = 0.006 + 0.015 = 0.021
    // chat total = 0.0315
    expect(chat?.cost).toBeCloseTo(0.0315, 4);
    // critic span: 500 in + 250 out = 0.0015 + 0.00375 = 0.00525
    expect(critic?.cost).toBeCloseTo(0.00525, 5);
  });

  it("untagged calls land in UNTAGGED_INVOKE (QB #3 honest stub)", () => {
    tracker.record("anthropic", "claude-sonnet-4-7", 1000, 500);
    tracker.record("openai", "gpt-4.1", 100, 50);

    const groups = tracker.byFlow();
    const untagged = groups.get(LLMFlow.UNTAGGED_INVOKE);

    expect(groups.size).toBe(1);
    expect(untagged).toBeDefined();
    expect(untagged?.spans).toBe(2);
  });

  it("recordTurn(flow) threads the tag end-to-end", () => {
    tracker.recordTurn(
      "anthropic",
      "claude-sonnet-4-7",
      { inputTokens: 1000, outputTokens: 500 },
      LLMFlow.MEMORY_UPDATE,
    );
    const groups = tracker.byFlow();
    expect(groups.get(LLMFlow.MEMORY_UPDATE)?.spans).toBe(1);
    expect(groups.has(LLMFlow.UNTAGGED_INVOKE)).toBe(false);
  });

  it("returns a fresh map on every call (immutability per QB #7)", () => {
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      100,
      50,
      undefined,
      LLMFlow.CHAT_RESPONSE,
    );

    const a = tracker.byFlow();
    const b = tracker.byFlow();
    // Different identity — caller can't mutate tracker state through the
    // returned Map. Equal contents.
    expect(a).not.toBe(b);
    expect(a.size).toBe(b.size);
    expect(a.get(LLMFlow.CHAT_RESPONSE)?.cost).toBe(
      b.get(LLMFlow.CHAT_RESPONSE)?.cost,
    );
  });

  it("includes cache tokens in the per-flow tokens total", () => {
    tracker.record(
      "anthropic",
      "claude-sonnet-4-7",
      1000,
      500,
      { cacheReadTokens: 2000, cacheWriteTokens: 100 },
      LLMFlow.CHAT_RESPONSE,
    );

    const groups = tracker.byFlow();
    const chat = groups.get(LLMFlow.CHAT_RESPONSE);
    // Total tokens INCLUDES cache tokens so the dashboard's
    // "% of spend by group" pivot can compare apples to apples.
    expect(chat?.tokens).toBe(1000 + 500 + 2000 + 100);
  });
});

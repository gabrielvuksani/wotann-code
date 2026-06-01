import { describe, expect, it } from "vitest";
import {
  exportFailoverOtlpEvent,
  planQuotaResume,
  resolveStateAwareFailover,
  restoreLaneConcurrency,
  transitionProviderFailure,
  transitionProviderSuccess,
  type ProviderLaneSnapshot,
} from "../../src/providers/state-aware-failover.js";
import type { FallbackEntry } from "../../src/providers/fallback-chain.js";

const chain: readonly FallbackEntry[] = [
  { provider: "anthropic", available: true, rateLimited: false, isFree: false },
  { provider: "openai", available: true, rateLimited: false, isFree: false },
  { provider: "gemini", available: true, rateLimited: false, isFree: true },
  { provider: "ollama", available: true, rateLimited: false, isFree: true },
];

function lane(provider: ProviderLaneSnapshot["provider"], state: ProviderLaneSnapshot["state"]): ProviderLaneSnapshot {
  return {
    provider,
    state,
    maxConcurrency: 4,
    currentConcurrency: state === "active" ? 2 : 0,
  };
}

describe("state-aware provider failover", () => {
  it("transitions rate-limit failures into a resumable quota state", () => {
    const next = transitionProviderFailure(lane("anthropic", "active"), {
      message: "429",
      rateLimited: true,
      quotaResetAt: 2_000,
    }, 1_000);

    expect(next).toMatchObject({
      state: "rate_limited",
      currentConcurrency: 0,
      quotaResetAt: 2_000,
      lastError: "429",
    });
  });

  it("restores lane concurrency after quota reset", () => {
    const limited = transitionProviderFailure(lane("openai", "active"), {
      message: "429",
      rateLimited: true,
      quotaResetAt: 2_000,
    }, 1_000);

    expect(transitionProviderSuccess(limited, 1_500).state).toBe("rate_limited");
    expect(transitionProviderSuccess(limited, 2_001)).toMatchObject({
      state: "active",
      currentConcurrency: 4,
      quotaResetAt: undefined,
      lastError: undefined,
    });
  });

  it("skips exhausted lanes and selects the next active provider", () => {
    const decision = resolveStateAwareFailover(chain, [
      lane("anthropic", "exhausted"),
      lane("openai", "active"),
    ]);

    expect(decision).toEqual({
      provider: "openai",
      reason: "selected",
      skipped: ["anthropic"],
    });
  });

  it("uses a free provider as last resort when all paid lanes are blocked", () => {
    const decision = resolveStateAwareFailover(chain, [
      lane("anthropic", "exhausted"),
      lane("openai", "exhausted"),
      lane("gemini", "exhausted"),
      lane("ollama", "active"),
    ]);

    expect(decision.provider).toBe("gemini");
    expect(decision.reason).toBe("free-last-resort");
  });

  it("bounds restored concurrency by maxConcurrency", () => {
    expect(
      restoreLaneConcurrency({
        provider: "openai",
        state: "recovering",
        maxConcurrency: 3,
        currentConcurrency: 99,
      }),
    ).toBe(3);
  });

  it("exports an OTLP-shaped failover event", () => {
    const event = exportFailoverOtlpEvent({
      fromProvider: "anthropic",
      toProvider: "openai",
      reason: "rate_limited",
      lane: lane("anthropic", "rate_limited"),
      now: 123,
    });

    expect(event.name).toBe("wotann.provider.failover");
    expect(event.timeUnixNano).toBe(123_000_000);
    expect(event.attributes).toMatchObject({
      "provider.from": "anthropic",
      "provider.to": "openai",
      "failover.reason": "rate_limited",
      "lane.state": "rate_limited",
    });
  });

  it("plans the next quota resume wake-up from rate-limited lanes", () => {
    expect(
      planQuotaResume([
        { ...lane("anthropic", "rate_limited"), quotaResetAt: 3_000 },
        { ...lane("openai", "rate_limited"), quotaResetAt: 2_000 },
        lane("ollama", "active"),
      ], 1_000),
    ).toEqual({ resumeAt: 2_000, providers: ["openai"] });
  });
});

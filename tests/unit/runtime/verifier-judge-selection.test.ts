import { describe, expect, it } from "vitest";

import {
  resolveRuntimeVerifierConfig,
  selectVerifierJudgeAdapter,
} from "../../../src/core/runtime.js";
import type { ProviderName } from "../../../src/core/types.js";
import type { ProviderAdapter } from "../../../src/providers/types.js";

function adapter(name: ProviderName): ProviderAdapter {
  return {
    name,
    capabilities: {
      supportsComputerUse: false,
      supportsToolCalling: false,
      supportsVision: false,
      supportsStreaming: true,
      supportsThinking: false,
      maxContextWindow: 8192,
    },
    async *query() {
      yield { type: "text" as const, content: "ok", provider: name };
      yield { type: "done" as const, content: "", provider: name };
    },
  };
}

describe("selectVerifierJudgeAdapter", () => {
  it("prefers an explicitly configured verifier provider", () => {
    const openai = adapter("openai");
    const gemini = adapter("gemini");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([
        ["openai", openai],
        ["gemini", gemini],
      ]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
      requestedProvider: "gemini",
      requestedModel: "gemini-2.5-flash",
    });

    expect(selection).toMatchObject({
      provider: "gemini",
      adapter: gemini,
      model: "gemini-2.5-flash",
      selfJudging: false,
    });
  });

  it("automatically chooses a distinct provider when no verifier provider is configured", () => {
    const openai = adapter("openai");
    const publicAdapter = adapter("public");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([
        ["openai", openai],
        ["public", publicAdapter],
      ]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
    });

    expect(selection).toMatchObject({
      provider: "public",
      adapter: publicAdapter,
      selfJudging: false,
    });
    expect(selection?.model).toBeUndefined();
  });

  it("falls back to self-judging only when no distinct adapter exists", () => {
    const openai = adapter("openai");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([["openai", openai]]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
    });

    expect(selection).toMatchObject({
      provider: "openai",
      adapter: openai,
      model: "gpt-5.5",
      selfJudging: true,
    });
  });

  it("does not use the response provider as verifier when a distinct provider exists", () => {
    const openai = adapter("openai");
    const gemini = adapter("gemini");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([
        ["openai", openai],
        ["gemini", gemini],
      ]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
      requestedProvider: "openai",
      requestedModel: "gpt-5.5",
    });

    expect(selection).toMatchObject({
      provider: "gemini",
      adapter: gemini,
      selfJudging: false,
      fallbackReason:
        "requested verifier provider matches response provider: openai; using distinct verifier provider gemini",
    });
  });

  it("falls back to a distinct provider if the requested provider is unavailable", () => {
    const openai = adapter("openai");
    const publicAdapter = adapter("public");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([
        ["openai", openai],
        ["public", publicAdapter],
      ]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
      requestedProvider: "missing-provider",
    });

    expect(selection).toMatchObject({
      provider: "public",
      adapter: publicAdapter,
      selfJudging: false,
      fallbackReason: "requested verifier provider unavailable: missing-provider",
    });
  });

  it("does not carry a model from an unavailable requested provider into self-judging fallback", () => {
    const openai = adapter("openai");
    const selection = selectVerifierJudgeAdapter({
      adapters: new Map([["openai", openai]]),
      responseProvider: "openai",
      responseModel: "gpt-5.5",
      requestedProvider: "missing-provider",
      requestedModel: "missing-provider-model",
    });

    expect(selection).toMatchObject({
      provider: "openai",
      model: "gpt-5.5",
      selfJudging: true,
      fallbackReason: "requested verifier provider unavailable: missing-provider",
    });
  });
});

describe("resolveRuntimeVerifierConfig", () => {
  it("defaults enabled verifier runtime to deep per-turn hard-block mode", () => {
    expect(resolveRuntimeVerifierConfig()).toMatchObject({
      enabled: true,
      mode: "deep",
      samplingRate: 1,
      riskGate: "off",
      actionOnReject: "block",
    });
    expect(resolveRuntimeVerifierConfig().checks).toEqual([
      "faithfulness",
      "safety",
      "format",
      "plan-action-match",
      "hallucination",
      "guardian",
      "four-perspective",
      "cove",
    ]);
  });
});

import { describe, expect, it } from "vitest";

import {
  ALL_LLM_FLOWS,
  LLMFlow,
  coerceFlow,
  flowGroup,
  withFlow,
} from "../../src/intelligence/llm-flows.js";

describe("LLMFlow registry", () => {
  it("exposes a stable readonly enum", () => {
    expect(LLMFlow.CHAT_RESPONSE).toBe("chat_response");
    expect(LLMFlow.UNTAGGED_INVOKE).toBe("untagged_invoke");
    // Frozen — runtime mutation should fail silently, but the type
    // says readonly so we just assert presence.
    expect(Object.values(LLMFlow).length).toBeGreaterThan(15);
  });

  it("ALL_LLM_FLOWS contains every value", () => {
    const fromMap = new Set(Object.values(LLMFlow));
    const fromList = new Set(ALL_LLM_FLOWS);
    expect(fromList).toEqual(fromMap);
  });

  describe("coerceFlow", () => {
    it("returns known flow names verbatim", () => {
      expect(coerceFlow("chat_response")).toBe("chat_response");
      expect(coerceFlow(LLMFlow.MEMORY_UPDATE)).toBe(LLMFlow.MEMORY_UPDATE);
    });

    it("falls back to untagged on unknown / empty / undefined", () => {
      expect(coerceFlow("nonsense")).toBe(LLMFlow.UNTAGGED_INVOKE);
      expect(coerceFlow("")).toBe(LLMFlow.UNTAGGED_INVOKE);
      expect(coerceFlow(undefined)).toBe(LLMFlow.UNTAGGED_INVOKE);
    });

    it("respects custom default fallback", () => {
      expect(coerceFlow("nonsense", LLMFlow.UNTAGGED_STREAM)).toBe(LLMFlow.UNTAGGED_STREAM);
    });
  });

  describe("withFlow", () => {
    it("returns the wrapped promise's value", async () => {
      const v = await withFlow(LLMFlow.CHAT_RESPONSE, async () => 42);
      expect(v).toBe(42);
    });
  });

  describe("flowGroup", () => {
    it("classifies primary user-facing flows", () => {
      expect(flowGroup(LLMFlow.CHAT_RESPONSE)).toBe("primary");
      expect(flowGroup(LLMFlow.PREFILL_CONTINUATION)).toBe("primary");
    });

    it("classifies support flows", () => {
      expect(flowGroup(LLMFlow.CONTEXT_COMPRESSION)).toBe("support");
      expect(flowGroup(LLMFlow.RERANK)).toBe("support");
      expect(flowGroup(LLMFlow.CRITIC_REVIEW)).toBe("support");
    });

    it("classifies background flows", () => {
      expect(flowGroup(LLMFlow.MEMORY_UPDATE)).toBe("background");
      expect(flowGroup(LLMFlow.UNTAGGED_INVOKE)).toBe("background");
      expect(flowGroup(LLMFlow.EMBED_QUERY)).toBe("background");
    });
  });
});

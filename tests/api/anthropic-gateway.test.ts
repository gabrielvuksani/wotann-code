import { describe, expect, it } from "vitest";

import {
  GatewayError,
  parseAnthropicRequest,
  translateAnthropicToOpenAI,
  translateOpenAIToAnthropic,
} from "../../src/api/anthropic-gateway.js";

describe("Anthropic gateway translator", () => {
  describe("parseAnthropicRequest", () => {
    it("requires model", () => {
      const body = JSON.stringify({ max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
      expect(() => parseAnthropicRequest(body)).toThrow(GatewayError);
    });
    it("requires max_tokens", () => {
      const body = JSON.stringify({ model: "x", messages: [{ role: "user", content: "hi" }] });
      expect(() => parseAnthropicRequest(body)).toThrow(GatewayError);
    });
    it("requires non-empty messages array", () => {
      const body = JSON.stringify({ model: "x", max_tokens: 100, messages: [] });
      expect(() => parseAnthropicRequest(body)).toThrow(GatewayError);
    });
    it("rejects non-JSON body", () => {
      expect(() => parseAnthropicRequest("not json {")).toThrow(GatewayError);
    });
    it("accepts valid request", () => {
      const body = JSON.stringify({
        model: "claude-sonnet-4-5",
        max_tokens: 100,
        messages: [{ role: "user", content: "hi" }],
      });
      const r = parseAnthropicRequest(body);
      expect(r.model).toBe("claude-sonnet-4-5");
      expect(r.max_tokens).toBe(100);
      expect(r.messages.length).toBe(1);
    });
  });

  describe("translateAnthropicToOpenAI", () => {
    it("converts string content", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 100,
        messages: [{ role: "user", content: "hello" }],
      });
      expect(r.messages.length).toBe(1);
      expect(r.messages[0]?.content).toBe("hello");
      expect(r.messages[0]?.role).toBe("user");
    });

    it("flattens text blocks", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 100,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "first" },
              { type: "text", text: "second" },
            ],
          },
        ],
      });
      expect(r.messages[0]?.content).toBe("first\nsecond");
    });

    it("prepends system message", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 100,
        system: "You are helpful.",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(r.messages.length).toBe(2);
      expect(r.messages[0]?.role).toBe("system");
      expect(r.messages[0]?.content).toBe("You are helpful.");
    });

    it("flattens system block array", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 100,
        system: [
          { type: "text", text: "Be terse." },
          { type: "text", text: "Be honest." },
        ],
        messages: [{ role: "user", content: "hi" }],
      });
      expect(r.messages[0]?.content).toBe("Be terse.\nBe honest.");
    });

    it("preserves max_tokens, temperature, stream", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 256,
        temperature: 0.7,
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(r.max_tokens).toBe(256);
      expect(r.temperature).toBe(0.7);
      expect(r.stream).toBe(true);
    });

    it("stringifies tool_use blocks (text-only fallback)", () => {
      const r = translateAnthropicToOpenAI({
        model: "x",
        max_tokens: 100,
        messages: [
          {
            role: "assistant",
            content: [
              { type: "text", text: "Let me search." },
              { type: "tool_use", id: "tu_1", name: "search", input: { q: "foo" } },
            ],
          },
        ],
      });
      expect(r.messages[0]?.content).toContain("Let me search.");
      expect(r.messages[0]?.content).toContain("tool_use");
      expect(r.messages[0]?.content).toContain("tu_1");
    });
  });

  describe("translateOpenAIToAnthropic", () => {
    it("wraps text content in a content block", () => {
      const r = translateOpenAIToAnthropic(
        {
          id: "chatcmpl_abc",
          model: "claude-sonnet-4-5",
          choices: [
            { index: 0, message: { role: "assistant", content: "Hi there." }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
        },
        "claude-sonnet-4-5",
      );
      expect(r.type).toBe("message");
      expect(r.role).toBe("assistant");
      expect(r.content.length).toBe(1);
      expect(r.content[0]?.text).toBe("Hi there.");
      expect(r.stop_reason).toBe("end_turn");
      expect(r.usage.input_tokens).toBe(5);
      expect(r.usage.output_tokens).toBe(10);
    });

    it("maps finish_reason length to max_tokens", () => {
      const r = translateOpenAIToAnthropic(
        {
          id: "x",
          model: "x",
          choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "length" }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        },
        "x",
      );
      expect(r.stop_reason).toBe("max_tokens");
    });

    it("maps finish_reason tool_calls to tool_use", () => {
      const r = translateOpenAIToAnthropic(
        {
          id: "x",
          model: "x",
          choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        },
        "x",
      );
      expect(r.stop_reason).toBe("tool_use");
    });

    it("synthesizes message id when missing", () => {
      const r = translateOpenAIToAnthropic(
        {
          id: "",
          model: "x",
          choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        },
        "x",
      );
      expect(r.id).toMatch(/^msg_[a-f0-9]+$/);
    });
  });

  describe("GatewayError envelope", () => {
    it("matches Anthropic error format", () => {
      const e = new GatewayError("invalid_request_error", "model is required");
      const env = e.toEnvelope();
      expect(env.type).toBe("error");
      expect(env.error.type).toBe("invalid_request_error");
      expect(env.error.message).toBe("model is required");
    });
  });
});

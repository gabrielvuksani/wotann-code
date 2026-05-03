/**
 * Wire-level coverage for the provider-agnostic `reasoningEffort` knob.
 *
 * Codifies the 2026-05-03 fix: every reasoning-tier adapter (codex,
 * openai-compat, anthropic) consumes `UnifiedQueryOptions.reasoningEffort`
 * and translates it into its native shape. Without this, the codex
 * Responses API for gpt-5.5 defaults server-side to `xhigh`, which
 * makes a 5-word prompt take 60–90s — captured in `~/.codex/log/codex-tui.log`
 * (`Selected effort: xhigh`).
 *
 * Three adapters, one knob:
 *   - codex            → body.reasoning.effort = "low"|"medium"|"high"|"xhigh"
 *   - openai-compat    → body.reasoning_effort = "low"|"medium"|"high"
 *   - anthropic        → body.thinking = { type: "enabled", budget_tokens }
 *
 * The runtime maps its `/thinking` setting into `reasoningEffort` on the
 * UnifiedQueryOptions. This file pins the wire-format contract so a
 * future refactor can't silently drop the body field.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createCodexAdapter } from "../../src/providers/codex-adapter.js";
import { createOpenAICompatAdapter } from "../../src/providers/openai-compat-adapter.js";
import type { UnifiedQueryOptions, ReasoningEffort } from "../../src/providers/types.js";

async function drain(gen: AsyncGenerator<unknown>): Promise<void> {
  for await (const _ of gen) {
    /* drain */
  }
}

function buildEmptyStreamResponse(lastCalledBody: { value?: unknown }) {
  return vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.body && init.method === "POST") {
      try {
        lastCalledBody.value = JSON.parse(init.body as string);
      } catch {
        lastCalledBody.value = init.body;
      }
    }
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  });
}

describe("reasoningEffort wire-level plumbing (provider-agnostic)", () => {
  const captured: { value?: unknown } = {};

  beforeEach(() => {
    captured.value = undefined;
    vi.stubGlobal("fetch", buildEmptyStreamResponse(captured));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("codex adapter", () => {
    it("default effort is 'low' when no reasoningEffort hint provided", async () => {
      const adapter = createCodexAdapter("cdx-test");
      const opts: UnifiedQueryOptions = {
        prompt: "test, who are you?",
        model: "gpt-5.5",
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning?: { effort?: string; summary?: string } };
      expect(body.reasoning?.effort).toBe("low");
      // Summary requested so the chatgpt-backend emits
      // `response.reasoning_summary_text.delta` events the UI can render.
      expect(body.reasoning?.summary).toBe("auto");
    });

    it.each<[ReasoningEffort, string]>([
      ["low", "low"],
      ["medium", "medium"],
      ["high", "high"],
      ["xhigh", "xhigh"],
      ["max", "xhigh"], // codex caps at xhigh
    ])("maps reasoningEffort=%s → body.reasoning.effort=%s", async (effort, expected) => {
      const adapter = createCodexAdapter("cdx-test");
      const opts: UnifiedQueryOptions = {
        prompt: "x",
        model: "gpt-5.5",
        reasoningEffort: effort,
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning?: { effort?: string } };
      expect(body.reasoning?.effort).toBe(expected);
    });

    it("legacy codexplan alias keeps high effort when no override given", async () => {
      const adapter = createCodexAdapter("cdx-test");
      const opts: UnifiedQueryOptions = {
        prompt: "x",
        model: "codexplan",
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning?: { effort?: string } };
      expect(body.reasoning?.effort).toBe("high");
    });

    it("explicit reasoningEffort overrides codexplan default", async () => {
      const adapter = createCodexAdapter("cdx-test");
      const opts: UnifiedQueryOptions = {
        prompt: "x",
        model: "codexplan",
        reasoningEffort: "low",
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning?: { effort?: string } };
      expect(body.reasoning?.effort).toBe("low");
    });
  });

  describe("codex SSE reasoning_summary event decoding", () => {
    /**
     * Reproduces the user's "Pondering… 75s with no thinking text"
     * report. The chatgpt-backend emits `reasoning_summary_text.delta`
     * for the summarized chain-of-thought; pre-fix the adapter only
     * decoded `reasoning.delta` (raw form, not on chatgpt backend) so
     * users saw a blank ThinkingSurface for the entire reasoning window.
     */
    it("decodes response.reasoning_summary_text.delta as thinking chunks", async () => {
      const fetchMock = vi.fn().mockImplementation(async () => {
        const body = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            const events = [
              `data: ${JSON.stringify({
                type: "response.reasoning_summary_part.added",
                item_id: "r1",
              })}\n\n`,
              `data: ${JSON.stringify({
                type: "response.reasoning_summary_text.delta",
                delta: "Let me think about who I am",
              })}\n\n`,
              `data: ${JSON.stringify({
                type: "response.reasoning_summary_text.delta",
                delta: " and what to say.",
              })}\n\n`,
              `data: ${JSON.stringify({
                type: "response.output_text.delta",
                delta: "I am WOTANN.",
              })}\n\n`,
              `data: [DONE]\n\n`,
            ];
            for (const e of events) controller.enqueue(enc.encode(e));
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const adapter = createCodexAdapter("cdx-test");
      const chunks: { type: string; content: string }[] = [];
      for await (const c of adapter.query({
        prompt: "test, who are you?",
        model: "gpt-5.5",
      }) as AsyncGenerator<{ type: string; content: string }>) {
        chunks.push({ type: c.type, content: c.content });
      }

      const thinkingChunks = chunks.filter((c) => c.type === "thinking");
      const textChunks = chunks.filter((c) => c.type === "text");

      // Reasoning summary deltas surface as thinking chunks so the UI's
      // ThinkingSurface renders them under the spinner.
      expect(thinkingChunks.length).toBeGreaterThanOrEqual(2);
      expect(thinkingChunks.map((c) => c.content).join("")).toContain("Let me think about who I am");

      // Text content reaches the user as text.
      expect(textChunks.map((c) => c.content).join("")).toBe("I am WOTANN.");
    });

    it("still decodes legacy response.reasoning.delta (raw form)", async () => {
      const fetchMock = vi.fn().mockImplementation(async () => {
        const body = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            const events = [
              `data: ${JSON.stringify({
                type: "response.reasoning.delta",
                delta: "Raw reasoning delta",
              })}\n\n`,
              `data: [DONE]\n\n`,
            ];
            for (const e of events) controller.enqueue(enc.encode(e));
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const adapter = createCodexAdapter("cdx-test");
      const chunks: { type: string; content: string }[] = [];
      for await (const c of adapter.query({
        prompt: "x",
        model: "gpt-5.5",
      }) as AsyncGenerator<{ type: string; content: string }>) {
        chunks.push({ type: c.type, content: c.content });
      }

      const thinkingChunks = chunks.filter((c) => c.type === "thinking");
      expect(thinkingChunks.map((c) => c.content).join("")).toContain("Raw reasoning delta");
    });
  });

  describe("openai-compat adapter (gpt-5 / o-series)", () => {
    it("default effort is 'low' when no reasoningEffort hint provided", async () => {
      const adapter = createOpenAICompatAdapter({
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        defaultModel: "gpt-5",
        models: ["gpt-5", "o3"],
        capabilities: {
          supportsComputerUse: false,
          supportsToolCalling: true,
          supportsVision: false,
          supportsStreaming: true,
          supportsThinking: true,
          maxContextWindow: 200_000,
        },
      });
      const opts: UnifiedQueryOptions = {
        prompt: "test, who are you?",
        model: "gpt-5",
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning_effort?: string };
      expect(body.reasoning_effort).toBe("low");
    });

    it.each<[ReasoningEffort, string]>([
      ["low", "low"],
      ["medium", "medium"],
      ["high", "high"],
      ["xhigh", "high"], // chat completions caps at high
      ["max", "high"],
    ])("maps reasoningEffort=%s → body.reasoning_effort=%s", async (effort, expected) => {
      const adapter = createOpenAICompatAdapter({
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
        defaultModel: "gpt-5",
        models: ["gpt-5"],
        capabilities: {
          supportsComputerUse: false,
          supportsToolCalling: true,
          supportsVision: false,
          supportsStreaming: true,
          supportsThinking: true,
          maxContextWindow: 200_000,
        },
      });
      const opts: UnifiedQueryOptions = {
        prompt: "x",
        model: "gpt-5",
        reasoningEffort: effort,
      };
      await drain(adapter.query(opts) as AsyncGenerator<unknown>).catch(() => {});
      const body = captured.value as { reasoning_effort?: string };
      expect(body.reasoning_effort).toBe(expected);
    });
  });
});

/**
 * Pollinations adapter tests — exercises the streaming path, model
 * cache, and 429 fall-through behavior with mocked fetch.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  createPollinationsAdapter,
  fetchPollinationsAnonymousModels,
  POLLINATIONS_BASE_URL,
  POLLINATIONS_BUNDLED_ANONYMOUS_MODELS,
  _resetPollinationsModelCache,
} from "../../../src/providers/public-tier/pollinations.js";

function sseBody(events: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

function mockResponse(body: ReadableStream<Uint8Array>, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Pollinations adapter", () => {
  beforeEach(() => {
    _resetPollinationsModelCache();
  });

  it("constructs with correct id, priority, and capabilities", () => {
    const adapter = createPollinationsAdapter();
    expect(adapter.id).toBe("pollinations");
    expect(adapter.priority).toBe(10);
    expect(adapter.capabilities.supportsToolCalling).toBe(true);
    expect(adapter.capabilities.supportsVision).toBe(false);
    expect(adapter.capabilities.maxContextWindow).toBe(128_000);
  });

  it("streams text deltas from a successful chat-completions response", async () => {
    const fetchImpl = (async (url: unknown, init: unknown) => {
      const u = String(url);
      const i = init as { method?: string };
      expect(u).toBe(`${POLLINATIONS_BASE_URL}/chat/completions`);
      expect(i.method).toBe("POST");
      const body = sseBody([
        JSON.stringify({ choices: [{ delta: { content: "hello " } }] }),
        JSON.stringify({ choices: [{ delta: { content: "world" }, finish_reason: "stop" }] }),
        JSON.stringify({ choices: [{}], usage: { total_tokens: 7 } }),
      ]);
      return mockResponse(body);
    }) as unknown as typeof fetch;

    const adapter = createPollinationsAdapter({ fetchImpl });
    const chunks = [];
    for await (const chunk of adapter.query({ prompt: "hi" })) {
      chunks.push(chunk);
    }
    const text = chunks
      .filter((c) => c.type === "text")
      .map((c) => c.content)
      .join("");
    expect(text).toBe("hello world");
    const done = chunks.find((c) => c.type === "done");
    expect(done?.tokensUsed).toBe(7);
  });

  it("surfaces 429 as rate_limited error chunk for fall-through", async () => {
    const fetchImpl = (async () => {
      return new Response("queue full", { status: 429 });
    }) as unknown as typeof fetch;

    const adapter = createPollinationsAdapter({ fetchImpl });
    const chunks = [];
    for await (const chunk of adapter.query({ prompt: "hi" })) {
      chunks.push(chunk);
    }
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.type).toBe("error");
    expect(chunks[0]?.code).toBe("rate_limited");
  });

  it("falls back to bundled model list when /models endpoint fails", async () => {
    const fetchImpl = (async () => {
      return new Response("oops", { status: 500 });
    }) as unknown as typeof fetch;

    const models = await fetchPollinationsAnonymousModels(fetchImpl);
    expect(models).toEqual(POLLINATIONS_BUNDLED_ANONYMOUS_MODELS);
  });

  it("filters /models to anonymous-tier entries and includes aliases", async () => {
    const fetchImpl = (async (url: unknown) => {
      const u = String(url);
      expect(u).toContain("text.pollinations.ai/models");
      return new Response(
        JSON.stringify([
          { name: "openai-fast", tier: "anonymous", aliases: ["openai", "gpt-oss"] },
          { name: "claude-paid", tier: "seed" }, // non-anonymous, must be excluded
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const models = await fetchPollinationsAnonymousModels(fetchImpl);
    expect(models).toContain("openai-fast");
    expect(models).toContain("openai");
    expect(models).toContain("gpt-oss");
    expect(models).not.toContain("claude-paid");
  });

  it("surfaces network errors as error chunks (not crashes)", async () => {
    const fetchImpl = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const adapter = createPollinationsAdapter({ fetchImpl });
    const chunks = [];
    for await (const chunk of adapter.query({ prompt: "hi" })) {
      chunks.push(chunk);
    }
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.type).toBe("error");
    expect(String(chunks[0]?.content)).toContain("pollinations");
  });
});

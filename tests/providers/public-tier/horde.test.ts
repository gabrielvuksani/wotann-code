/**
 * AI Horde adapter tests — exercises the anonymous Bearer header,
 * 429/503 fall-through, and the Client-Agent declaration.
 */

import { describe, it, expect } from "vitest";
import {
  createHordeAdapter,
  HORDE_BASE_URL,
  HORDE_ANONYMOUS_KEY,
  HORDE_BUNDLED_MODELS,
} from "../../../src/providers/public-tier/horde.js";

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

describe("AI Horde adapter", () => {
  it("constructs with correct id, priority, and conservative capabilities", () => {
    const adapter = createHordeAdapter();
    expect(adapter.id).toBe("horde");
    expect(adapter.priority).toBe(50);
    // Horde's compat layer drops tool-call support — must be reported false.
    expect(adapter.capabilities.supportsToolCalling).toBe(false);
    expect(adapter.capabilities.maxContextWindow).toBe(8_192);
  });

  it("sends the anonymous '0000000000' bearer + Client-Agent header", async () => {
    let capturedHeaders: Record<string, string> = {};
    const fetchImpl = (async (url: unknown, init: unknown) => {
      const u = String(url);
      const i = init as { headers: Record<string, string> };
      expect(u).toBe(`${HORDE_BASE_URL}/chat/completions`);
      capturedHeaders = i.headers;
      const body = sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      ]);
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;

    const adapter = createHordeAdapter({ fetchImpl });
    for await (const _ of adapter.query({ prompt: "hi" })) {
      /* drain */
    }
    expect(capturedHeaders["Authorization"]).toBe(`Bearer ${HORDE_ANONYMOUS_KEY}`);
    expect(capturedHeaders["apikey"]).toBe(HORDE_ANONYMOUS_KEY);
    expect(capturedHeaders["Client-Agent"]).toContain("wotann");
  });

  it("treats 429 as rate_limited fall-through", async () => {
    const fetchImpl = (async () => {
      return new Response("queue full", { status: 429 });
    }) as unknown as typeof fetch;

    const adapter = createHordeAdapter({ fetchImpl });
    const chunks = [];
    for await (const c of adapter.query({ prompt: "hi" })) chunks.push(c);
    expect(chunks[0]?.type).toBe("error");
    expect(chunks[0]?.code).toBe("rate_limited");
  });

  it("treats 503 (worker unavailable) as rate_limited fall-through", async () => {
    const fetchImpl = (async () => {
      return new Response("no workers", { status: 503 });
    }) as unknown as typeof fetch;

    const adapter = createHordeAdapter({ fetchImpl });
    const chunks = [];
    for await (const c of adapter.query({ prompt: "hi" })) chunks.push(c);
    expect(chunks[0]?.code).toBe("rate_limited");
  });

  it("returns the bundled model list (no live fetch — see file comment)", async () => {
    const adapter = createHordeAdapter();
    const models = await adapter.listModels();
    expect(models).toEqual(HORDE_BUNDLED_MODELS);
    expect(models.length).toBeGreaterThan(0);
  });

  it("surfaces network errors without crashing the chain", async () => {
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    const adapter = createHordeAdapter({ fetchImpl });
    const chunks = [];
    for await (const c of adapter.query({ prompt: "hi" })) chunks.push(c);
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.type).toBe("error");
    expect(String(chunks[0]?.content)).toContain("horde");
  });
});

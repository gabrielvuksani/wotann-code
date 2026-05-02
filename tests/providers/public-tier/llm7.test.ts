/**
 * LLM7.io adapter tests — anonymous-tier streaming + token override +
 * 429 fall-through.
 */

import { describe, it, expect } from "vitest";
import type { StreamChunk } from "../../../src/providers/types.js";
import {
  createLlm7Adapter,
  LLM7_BASE_URL,
  LLM7_BUNDLED_MODELS,
  LLM7_DEFAULT_MODEL,
  LLM7_CAPABILITIES,
} from "../../../src/providers/public-tier/llm7.js";

function makeFakeFetch(
  factory: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return ((url: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(factory(String(url), init))) as typeof fetch;
}

function streamingResponse(chunks: readonly string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<readonly StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of gen) out.push(chunk);
  return out;
}

describe("LLM7 adapter — capabilities", () => {
  it("advertises vision support (GLM-4.6V)", () => {
    expect(LLM7_CAPABILITIES.supportsVision).toBe(true);
  });
  it("advertises tool-calling support", () => {
    expect(LLM7_CAPABILITIES.supportsToolCalling).toBe(true);
  });
  it("advertises 131K context (Llama 3.1 8B Turbo ceiling)", () => {
    expect(LLM7_CAPABILITIES.maxContextWindow).toBe(131_072);
  });
});

describe("LLM7 adapter — bundled catalog", () => {
  it("includes gpt-oss-20b as default", () => {
    expect(LLM7_DEFAULT_MODEL).toBe("gpt-oss-20b");
    expect(LLM7_BUNDLED_MODELS).toContain("gpt-oss-20b");
  });
  it("includes vision model GLM-4.6V-Flash", () => {
    expect(LLM7_BUNDLED_MODELS).toContain("GLM-4.6V-Flash");
  });
  it("includes Codestral for code", () => {
    expect(LLM7_BUNDLED_MODELS).toContain("codestral-latest");
  });
});

describe("LLM7 adapter — query streaming", () => {
  it("streams text chunks (anonymous, no Authorization header)", async () => {
    let observedAuth: string | null = "FAIL";
    const fetchImpl = makeFakeFetch((url, init) => {
      expect(url).toBe(`${LLM7_BASE_URL}/chat/completions`);
      const headers = init?.headers as Record<string, string> | undefined;
      observedAuth = headers?.["Authorization"] ?? null;
      return streamingResponse([
        'data: {"choices":[{"delta":{"content":"Hi"}}]}\n',
        'data: {"choices":[{"finish_reason":"stop"}]}\n',
        "data: [DONE]\n",
      ]);
    });
    const adapter = createLlm7Adapter({ fetchImpl });
    const result = await collect(adapter.query({ prompt: "hi" }));
    expect(observedAuth).toBeNull();
    const texts = result.filter((c) => c.type === "text").map((c) => c.content);
    expect(texts.join("")).toBe("Hi");
  });

  it("attaches Authorization header when WOTANN_LLM7_TOKEN is set", async () => {
    process.env["WOTANN_LLM7_TOKEN"] = "test-token-123";
    let observedAuth = "";
    const fetchImpl = makeFakeFetch((_url, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      observedAuth = headers?.["Authorization"] ?? "";
      return streamingResponse(["data: [DONE]\n"]);
    });
    const adapter = createLlm7Adapter({ fetchImpl });
    await collect(adapter.query({ prompt: "hi" }));
    delete process.env["WOTANN_LLM7_TOKEN"];
    expect(observedAuth).toBe("Bearer test-token-123");
  });

  it("falls through on 429 with code:rate_limited", async () => {
    const fetchImpl = makeFakeFetch(() => new Response("Too many", { status: 429 }));
    const adapter = createLlm7Adapter({ fetchImpl });
    const result = await collect(adapter.query({ prompt: "hi" }));
    expect(result[0]?.type).toBe("error");
    expect(result[0]?.code).toBe("rate_limited");
  });
});

describe("LLM7 adapter — adapter contract", () => {
  it("registers id=llm7 and priority=20", () => {
    const adapter = createLlm7Adapter();
    expect(adapter.id).toBe("llm7");
    expect(adapter.priority).toBe(20);
  });
  it("priority places LLM7 between Pollinations(10) and OVHcloud(30)", async () => {
    const adapter = createLlm7Adapter();
    expect(adapter.priority).toBeGreaterThan(10);
    expect(adapter.priority).toBeLessThan(30);
  });
});

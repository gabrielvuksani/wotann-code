/**
 * OVHcloud adapter tests — anonymous-tier streaming + 429 fall-through +
 * default-model resolution.
 */

import { describe, it, expect } from "vitest";
import type { UnifiedQueryOptions, StreamChunk } from "../../../src/providers/types.js";
import {
  createOvhCloudAdapter,
  OVHCLOUD_BASE_URL,
  OVHCLOUD_BUNDLED_MODELS,
  OVHCLOUD_DEFAULT_MODEL,
  OVHCLOUD_CAPABILITIES,
} from "../../../src/providers/public-tier/ovhcloud.js";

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

describe("OVHcloud adapter — capabilities", () => {
  it("advertises vision support", () => {
    expect(OVHCLOUD_CAPABILITIES.supportsVision).toBe(true);
  });
  it("advertises tool-calling support", () => {
    expect(OVHCLOUD_CAPABILITIES.supportsToolCalling).toBe(true);
  });
  it("advertises 256K context", () => {
    expect(OVHCLOUD_CAPABILITIES.maxContextWindow).toBe(256_000);
  });
});

describe("OVHcloud adapter — bundled catalog", () => {
  it("includes Llama 3.3 70B as default", () => {
    expect(OVHCLOUD_DEFAULT_MODEL).toBe("Meta-Llama-3.3-70B-Instruct");
    expect(OVHCLOUD_BUNDLED_MODELS).toContain("Meta-Llama-3.3-70B-Instruct");
  });
  it("includes GPT-OSS 120B for reasoning", () => {
    expect(OVHCLOUD_BUNDLED_MODELS).toContain("gpt-oss-120b");
  });
  it("includes Qwen2.5-VL-72B for vision", () => {
    expect(OVHCLOUD_BUNDLED_MODELS).toContain("Qwen2.5-VL-72B-Instruct");
  });
  it("includes Qwen3-Coder for code-specialized 256K context", () => {
    expect(OVHCLOUD_BUNDLED_MODELS).toContain("Qwen3-Coder-30B-A3B-Instruct");
  });
});

describe("OVHcloud adapter — query streaming", () => {
  it("streams text chunks from a happy-path response", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n',
      'data: {"choices":[{"delta":{"content":" world"}}]}\n',
      'data: {"choices":[{"finish_reason":"stop"}],"usage":{"total_tokens":42}}\n',
      "data: [DONE]\n",
    ];
    const fetchImpl = makeFakeFetch((url) => {
      expect(url).toBe(`${OVHCLOUD_BASE_URL}/chat/completions`);
      return streamingResponse(chunks);
    });
    const adapter = createOvhCloudAdapter({ fetchImpl });
    const opts: UnifiedQueryOptions = { prompt: "hi" };
    const result = await collect(adapter.query(opts));
    const texts = result.filter((c) => c.type === "text").map((c) => c.content);
    expect(texts.join("")).toBe("Hello world");
    const last = result[result.length - 1];
    expect(last?.type).toBe("done");
    expect(last?.tokensUsed).toBe(42);
  });

  it("falls through on 429 with code:rate_limited", async () => {
    const fetchImpl = makeFakeFetch(() => new Response("Too many", { status: 429 }));
    const adapter = createOvhCloudAdapter({ fetchImpl });
    const result = await collect(adapter.query({ prompt: "hi" }));
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe("error");
    expect(result[0]?.code).toBe("rate_limited");
  });

  it("surfaces non-2xx errors honestly (no fallthrough)", async () => {
    const fetchImpl = makeFakeFetch(() => new Response("server error", { status: 500 }));
    const adapter = createOvhCloudAdapter({ fetchImpl });
    const result = await collect(adapter.query({ prompt: "hi" }));
    expect(result[0]?.type).toBe("error");
    expect(result[0]?.code).toBeUndefined();
    expect(result[0]?.content).toContain("HTTP 500");
  });
});

describe("OVHcloud adapter — model resolution", () => {
  it("uses bundled default when options.model is empty", async () => {
    let observedModel = "";
    const fetchImpl = makeFakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      observedModel = body.model;
      return streamingResponse(["data: [DONE]\n"]);
    });
    const adapter = createOvhCloudAdapter({ fetchImpl });
    await collect(adapter.query({ prompt: "hi" }));
    expect(observedModel).toBe(OVHCLOUD_DEFAULT_MODEL);
  });

  it("respects WOTANN_OVHCLOUD_MODEL env override", async () => {
    process.env["WOTANN_OVHCLOUD_MODEL"] = "gpt-oss-120b";
    let observedModel = "";
    const fetchImpl = makeFakeFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      observedModel = body.model;
      return streamingResponse(["data: [DONE]\n"]);
    });
    const adapter = createOvhCloudAdapter({ fetchImpl });
    await collect(adapter.query({ prompt: "hi" }));
    delete process.env["WOTANN_OVHCLOUD_MODEL"];
    expect(observedModel).toBe("gpt-oss-120b");
  });
});

describe("OVHcloud adapter — adapter contract", () => {
  it("registers id=ovhcloud and priority=30", () => {
    const adapter = createOvhCloudAdapter();
    expect(adapter.id).toBe("ovhcloud");
    expect(adapter.priority).toBe(30);
  });
  it("listModels returns the bundled catalog", async () => {
    const adapter = createOvhCloudAdapter();
    const models = await adapter.listModels();
    expect(models).toEqual(OVHCLOUD_BUNDLED_MODELS);
  });
});

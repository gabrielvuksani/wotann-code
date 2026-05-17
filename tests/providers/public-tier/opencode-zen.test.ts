/**
 * Tests for the OpenCode Zen anonymous adapter.
 *
 * Mocks the fetch boundary because the real endpoint has IP-level rate
 * limits and we don't want CI runners burning the trial bucket on
 * every commit. The contract under test:
 *
 *   1. Anonymous-only model gate — pre-flight rejects paid models.
 *   2. Authorization header is `Bearer public`.
 *   3. SSE stream is parsed into text/done chunks.
 *   4. 401 / 429 / network error → structured error chunks with
 *      code:"rate_limited" so the fallback chain falls through.
 */

import { describe, it, expect } from "vitest";
import {
  createOpenCodeZenAdapter,
  isAnonymouslyAccessibleModel,
  OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS,
  OPENCODE_ZEN_CHAT_URL,
} from "../../../src/providers/public-tier/opencode-zen.js";
import type { StreamChunk } from "../../../src/providers/types.js";

/**
 * Helper: build a fake fetch that returns a controlled streaming
 * response. The body is a fake ReadableStream emitting the given SSE
 * lines.
 */
function fakeFetch(args: {
  status?: number;
  sseLines?: readonly string[];
  capturedRequest?: (input: RequestInfo | URL, init?: RequestInit) => void;
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    args.capturedRequest?.(input, init);
    const status = args.status ?? 200;
    const sseLines = args.sseLines ?? [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        for (const line of sseLines) {
          controller.enqueue(enc.encode(line + "\n"));
        }
        controller.close();
      },
    });
    return new Response(body, {
      status,
      headers: { "Content-Type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const c of gen) out.push(c);
  return out;
}

describe("isAnonymouslyAccessibleModel", () => {
  it("accepts every bundled free model", () => {
    for (const m of OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS) {
      expect(isAnonymouslyAccessibleModel(m)).toBe(true);
    }
  });

  it("accepts any '-free'-suffix model id", () => {
    expect(isAnonymouslyAccessibleModel("future-model-free")).toBe(true);
  });

  it("accepts 'qwen3.6-plus-free' (verified working 2026-05-16)", () => {
    expect(isAnonymouslyAccessibleModel("qwen3.6-plus-free")).toBe(true);
  });

  it("still accepts legacy 'big-p' alias for backward compat (server may resurrect)", () => {
    // The `isAnonymouslyAccessibleModel` predicate keeps `big-p` in its
    // allow-list even though the model returns 4xx today — the server-side
    // routing may bring it back, and the cost of allowing a probe is a
    // cleanly-handled fallthrough on this side of the chain.
    expect(isAnonymouslyAccessibleModel("big-p")).toBe(true);
  });

  it("rejects paid models", () => {
    expect(isAnonymouslyAccessibleModel("gpt-5-nano")).toBe(false);
    expect(isAnonymouslyAccessibleModel("claude-opus-4-7")).toBe(false);
    expect(isAnonymouslyAccessibleModel("deepseek-v4-flash")).toBe(false); // no -free
  });

  it("rejects empty / non-string", () => {
    expect(isAnonymouslyAccessibleModel("")).toBe(false);
    expect(isAnonymouslyAccessibleModel(null as unknown as string)).toBe(false);
  });
});

describe("createOpenCodeZenAdapter — happy path", () => {
  it("sends Authorization: Bearer public + parses an SSE text chunk", async () => {
    let capturedAuth: string | undefined;
    let capturedUrl: string | undefined;
    const fetchImpl = fakeFetch({
      sseLines: [
        'data: {"choices":[{"delta":{"content":"hello"}}]}',
        'data: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}',
        "data: [DONE]",
      ],
      capturedRequest: (input, init) => {
        capturedUrl = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        capturedAuth = headers?.["Authorization"];
      },
    });
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    const chunks = await collect(
      adapter.query({ prompt: "hi", model: "deepseek-v4-flash-free" }),
    );
    expect(capturedAuth).toBe("Bearer public");
    expect(capturedUrl).toBe(OPENCODE_ZEN_CHAT_URL);
    const texts = chunks.filter((c) => c.type === "text").map((c) => c.content);
    expect(texts.join("")).toBe("hello world");
    const final = chunks[chunks.length - 1];
    expect(final?.type).toBe("done");
  });

  it("uses WOTANN_OPENCODE_ZEN_MODEL env override when no model is supplied", async () => {
    let capturedBody: string | undefined;
    const fetchImpl = fakeFetch({
      sseLines: ["data: [DONE]"],
      capturedRequest: (_input, init) => {
        capturedBody = init?.body as string;
      },
    });
    process.env["WOTANN_OPENCODE_ZEN_MODEL"] = "minimax-m2.5-free";
    try {
      const adapter = createOpenCodeZenAdapter({ fetchImpl });
      await collect(adapter.query({ prompt: "hi" }));
      expect(capturedBody).toContain('"model":"minimax-m2.5-free"');
    } finally {
      delete process.env["WOTANN_OPENCODE_ZEN_MODEL"];
    }
  });

  it("falls back to the bundled-first model when no override is set", async () => {
    let capturedBody: string | undefined;
    const fetchImpl = fakeFetch({
      sseLines: ["data: [DONE]"],
      capturedRequest: (_input, init) => {
        capturedBody = init?.body as string;
      },
    });
    delete process.env["WOTANN_OPENCODE_ZEN_MODEL"];
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    await collect(adapter.query({ prompt: "hi" }));
    expect(capturedBody).toContain(
      `"model":"${OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS[0]}"`,
    );
  });
});

describe("createOpenCodeZenAdapter — error paths", () => {
  it("pre-flight rejects paid models with code:rate_limited (chain falls through)", async () => {
    const fetchImpl = fakeFetch({ sseLines: [] });
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    const chunks = await collect(adapter.query({ prompt: "hi", model: "gpt-5-nano" }));
    expect(chunks).toHaveLength(1);
    const c = chunks[0];
    expect(c?.type).toBe("error");
    if (c?.type !== "error") throw new Error("unreachable");
    expect(c.code).toBe("rate_limited");
    expect(c.content).toMatch(/requires a paid api key/);
  });

  it("maps 429 to structured rate_limited error", async () => {
    const fetchImpl = fakeFetch({ status: 429, sseLines: [] });
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    const chunks = await collect(
      adapter.query({ prompt: "hi", model: "deepseek-v4-flash-free" }),
    );
    expect(chunks[0]?.type).toBe("error");
    if (chunks[0]?.type !== "error") throw new Error("unreachable");
    expect(chunks[0].code).toBe("rate_limited");
  });

  it("maps 401 to structured rate_limited error", async () => {
    const fetchImpl = fakeFetch({ status: 401, sseLines: [] });
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    const chunks = await collect(
      adapter.query({ prompt: "hi", model: "deepseek-v4-flash-free" }),
    );
    expect(chunks[0]?.type).toBe("error");
    if (chunks[0]?.type !== "error") throw new Error("unreachable");
    expect(chunks[0].code).toBe("rate_limited");
    expect(chunks[0].content).toMatch(/anonymous auth rejected/);
  });

  it("maps network errors to structured rate_limited error", async () => {
    const fetchImpl = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    const adapter = createOpenCodeZenAdapter({ fetchImpl });
    const chunks = await collect(
      adapter.query({ prompt: "hi", model: "deepseek-v4-flash-free" }),
    );
    expect(chunks[0]?.type).toBe("error");
    if (chunks[0]?.type !== "error") throw new Error("unreachable");
    expect(chunks[0].code).toBe("rate_limited");
    expect(chunks[0].content).toContain("ECONNRESET");
  });
});

describe("createOpenCodeZenAdapter — metadata", () => {
  it("exposes id, priority, capabilities", () => {
    const adapter = createOpenCodeZenAdapter();
    expect(adapter.id).toBe("opencode-zen");
    expect(adapter.priority).toBe(25);
    expect(adapter.capabilities.supportsStreaming).toBe(true);
    expect(adapter.capabilities.supportsComputerUse).toBe(false);
  });

  it("listModels returns the bundled list", async () => {
    const adapter = createOpenCodeZenAdapter();
    const models = await adapter.listModels();
    expect(models).toEqual(OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS);
  });
});

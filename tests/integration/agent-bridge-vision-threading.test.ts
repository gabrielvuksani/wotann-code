/**
 * Vision media threading test — closes audit finding H3.
 *
 * The four major adapters consume `options.media` from UnifiedQueryOptions,
 * but until round-63 turn-23 the runtime's public WotannQueryOptions
 * lacked a `media?` field so callers had no way to pass images. This
 * test asserts the new field threads from WotannQueryOptions through
 * AgentBridge.query() into the adapter's UnifiedQueryOptions intact.
 */

import { describe, it, expect } from "vitest";
import { AgentBridge } from "../../src/core/agent-bridge.js";
import { ModelRouter } from "../../src/providers/model-router.js";
import { RateLimitManager } from "../../src/providers/rate-limiter.js";
import type {
  ProviderAdapter,
  UnifiedQueryOptions,
  StreamChunk,
} from "../../src/providers/types.js";
import type { VisionInput } from "../../src/vision/types.js";
import type { WotannQueryOptions, ProviderName } from "../../src/core/types.js";

function makeRecordingAdapter(captured: { options: UnifiedQueryOptions | null }): ProviderAdapter {
  const adapter: ProviderAdapter = {
    id: "test-openai",
    name: "openai" as ProviderName,
    transport: "chat_completions" as const,
    capabilities: {
      supportsComputerUse: false,
      supportsToolCalling: true,
      supportsVision: true,
      supportsStreaming: true,
      supportsThinking: false,
      maxContextWindow: 128_000,
    },
    async *query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
      captured.options = options;
      yield { type: "text", content: "ok", model: options.model ?? "test", provider: "openai" };
      yield { type: "done", content: "", model: options.model ?? "test", provider: "openai" };
    },
    async listModels() {
      return ["test-model"];
    },
    async isAvailable() {
      return true;
    },
  };
  return adapter;
}

function makeImage(): VisionInput {
  return {
    id: "test-img-1",
    kind: "image",
    mime: "image/png",
    source: {
      kind: "buffer",
      // 1x1 transparent PNG bytes (smallest valid PNG)
      bytes: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      ),
    },
    sizeBytes: 67,
  };
}

function makeBridge(adapter: ProviderAdapter): AgentBridge {
  return new AgentBridge({
    adapters: new Map<ProviderName, ProviderAdapter>([["openai" as ProviderName, adapter]]),
    router: new ModelRouter({
      availableProviders: new Set<ProviderName>(["openai" as ProviderName]),
      ollamaModels: [],
    }),
    rateLimiter: new RateLimitManager(["openai" as ProviderName]),
    defaultProvider: "openai" as ProviderName,
  });
}

describe("AgentBridge vision media threading (H3 audit closure)", () => {
  it("threads options.media from WotannQueryOptions to UnifiedQueryOptions", async () => {
    const captured: { options: UnifiedQueryOptions | null } = { options: null };
    const adapter = makeRecordingAdapter(captured);
    const bridge = makeBridge(adapter);
    const wotannOptions: WotannQueryOptions = {
      prompt: "What's in this image?",
      provider: "openai" as ProviderName,
      media: [makeImage()],
    };
    for await (const _ of bridge.query(wotannOptions)) void _;

    expect(captured.options).not.toBeNull();
    expect(captured.options?.media).toBeDefined();
    expect(captured.options?.media).toHaveLength(1);
    expect(captured.options?.media?.[0]?.kind).toBe("image");
    expect(captured.options?.media?.[0]?.mime).toBe("image/png");
  });

  it("omits media when not provided (no noisy undefined on wire)", async () => {
    const captured: { options: UnifiedQueryOptions | null } = { options: null };
    const adapter = makeRecordingAdapter(captured);
    const bridge = makeBridge(adapter);
    const wotannOptions: WotannQueryOptions = {
      prompt: "hello text-only",
      provider: "openai" as ProviderName,
    };
    for await (const _ of bridge.query(wotannOptions)) void _;
    expect(captured.options?.media).toBeUndefined();
  });

  it("threads multiple media entries", async () => {
    const captured: { options: UnifiedQueryOptions | null } = { options: null };
    const adapter = makeRecordingAdapter(captured);
    const bridge = makeBridge(adapter);
    const wotannOptions: WotannQueryOptions = {
      prompt: "compare",
      provider: "openai" as ProviderName,
      media: [makeImage(), makeImage()],
    };
    for await (const _ of bridge.query(wotannOptions)) void _;
    expect(captured.options?.media).toHaveLength(2);
  });

  it("omits media when an empty array is supplied (defensive)", async () => {
    const captured: { options: UnifiedQueryOptions | null } = { options: null };
    const adapter = makeRecordingAdapter(captured);
    const bridge = makeBridge(adapter);
    const wotannOptions: WotannQueryOptions = {
      prompt: "still text-only",
      provider: "openai" as ProviderName,
      media: [],
    };
    for await (const _ of bridge.query(wotannOptions)) void _;
    expect(captured.options?.media).toBeUndefined();
  });
});

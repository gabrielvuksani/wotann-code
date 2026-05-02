/**
 * Public-tier fallback chain tests — verifies the cascade behavior when
 * adapters return rate_limited errors.
 */

import { describe, it, expect } from "vitest";
import {
  createPublicTierFallbackChain,
  buildDefaultPublicTierChain,
} from "../../../src/providers/public-tier/fallback-chain.js";
import type { PublicTierAdapter } from "../../../src/providers/public-tier/pollinations.js";
import type {
  StreamChunk,
  UnifiedQueryOptions,
  ProviderCapabilities,
} from "../../../src/providers/types.js";

const PERMISSIVE_CAPS: ProviderCapabilities = {
  supportsComputerUse: false,
  supportsToolCalling: true,
  supportsVision: false,
  supportsStreaming: true,
  supportsThinking: false,
  maxContextWindow: 4096,
};

function makeStubAdapter(
  id: string,
  priority: number,
  chunks: readonly StreamChunk[],
  models: readonly string[] = [],
): PublicTierAdapter {
  return {
    id,
    priority,
    capabilities: PERMISSIVE_CAPS,
    async *query(_options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
      for (const chunk of chunks) yield chunk;
    },
    async listModels(): Promise<readonly string[]> {
      return models;
    },
  };
}

describe("public-tier fallback chain", () => {
  it("returns the FIRST adapter's chunks when it succeeds", async () => {
    const a = makeStubAdapter("a", 10, [
      { type: "text", content: "from-a", provider: "public" },
      { type: "done", content: "", provider: "public", stopReason: "stop" },
    ]);
    const b = makeStubAdapter("b", 50, [
      { type: "text", content: "from-b", provider: "public" },
    ]);
    const chain = createPublicTierFallbackChain({ adapters: [a, b] });
    const collected: StreamChunk[] = [];
    for await (const c of chain.query({ prompt: "hi" })) collected.push(c);
    const text = collected
      .filter((c) => c.type === "text")
      .map((c) => c.content)
      .join("");
    expect(text).toBe("from-a");
  });

  it("falls through on rate_limited error to the next adapter", async () => {
    const limited = makeStubAdapter("limited", 10, [
      {
        type: "error",
        content: "queue full",
        code: "rate_limited",
        provider: "public",
        stopReason: "error",
      },
    ]);
    const fallback = makeStubAdapter("fallback", 50, [
      { type: "text", content: "rescued", provider: "public" },
      { type: "done", content: "", provider: "public", stopReason: "stop" },
    ]);
    const chain = createPublicTierFallbackChain({ adapters: [limited, fallback] });
    const collected: StreamChunk[] = [];
    for await (const c of chain.query({ prompt: "hi" })) collected.push(c);
    const text = collected
      .filter((c) => c.type === "text")
      .map((c) => c.content)
      .join("");
    expect(text).toBe("rescued");
  });

  it("does NOT fall through on non-rate-limited errors (auth, format, etc.)", async () => {
    const failed = makeStubAdapter("failed", 10, [
      {
        type: "error",
        content: "bad payload",
        provider: "public",
        stopReason: "error",
      },
    ]);
    const fallback = makeStubAdapter("fallback", 50, [
      { type: "text", content: "should-not-be-seen", provider: "public" },
    ]);
    const chain = createPublicTierFallbackChain({ adapters: [failed, fallback] });
    const collected: StreamChunk[] = [];
    for await (const c of chain.query({ prompt: "hi" })) collected.push(c);
    // The fallback adapter must not run because the first adapter's
    // error wasn't rate_limited — the user gets the real error.
    expect(collected.length).toBe(1);
    expect(collected[0]?.type).toBe("error");
    expect(String(collected[0]?.content)).toContain("bad payload");
  });

  it("yields a synthesised final error when ALL adapters rate-limit", async () => {
    const a = makeStubAdapter("a", 10, [
      {
        type: "error",
        content: "a-limit",
        code: "rate_limited",
        provider: "public",
        stopReason: "error",
      },
    ]);
    const b = makeStubAdapter("b", 50, [
      {
        type: "error",
        content: "b-limit",
        code: "rate_limited",
        provider: "public",
        stopReason: "error",
      },
    ]);
    const chain = createPublicTierFallbackChain({ adapters: [a, b] });
    const collected: StreamChunk[] = [];
    for await (const c of chain.query({ prompt: "hi" })) collected.push(c);
    expect(collected.length).toBe(1);
    expect(collected[0]?.type).toBe("error");
    // Legacy-compat error format: keeps the `Free public tier rate-limit`
    // prefix and the ANTHROPIC_API_KEY/Ollama guidance that user-facing
    // surfaces (wotann doctor, CLI errors) parse for.
    expect(String(collected[0]?.content)).toContain("Free public tier rate-limit");
    expect(String(collected[0]?.content)).toContain("ANTHROPIC_API_KEY");
    expect(String(collected[0]?.content)).toContain("Ollama");
    expect(String(collected[0]?.content)).toContain("a, b"); // both adapters listed as tried
  });

  it("orders adapters by priority ascending (low priority = primary)", () => {
    const high = makeStubAdapter("high", 100, []);
    const mid = makeStubAdapter("mid", 50, []);
    const low = makeStubAdapter("low", 10, []);
    // Insertion order intentionally scrambled to verify sort.
    const chain = createPublicTierFallbackChain({ adapters: [high, low, mid] });
    expect(chain.adapters.map((a) => a.id)).toEqual(["low", "mid", "high"]);
  });

  it("reports a UNION of capabilities across adapters", () => {
    const tools = makeStubAdapter("tools", 10, []);
    // Override capabilities for the second adapter to verify union math.
    const vision: PublicTierAdapter = {
      ...makeStubAdapter("vision", 50, []),
      capabilities: { ...PERMISSIVE_CAPS, supportsVision: true, supportsToolCalling: false },
    };
    const chain = createPublicTierFallbackChain({ adapters: [tools, vision] });
    expect(chain.capabilities.supportsToolCalling).toBe(true); // from tools
    expect(chain.capabilities.supportsVision).toBe(true); // from vision
  });

  it("merges model lists across adapters with de-duplication", async () => {
    const a = makeStubAdapter("a", 10, [], ["x", "y"]);
    const b = makeStubAdapter("b", 50, [], ["y", "z"]);
    const chain = createPublicTierFallbackChain({ adapters: [a, b] });
    const models = await chain.listModels();
    expect(new Set(models)).toEqual(new Set(["x", "y", "z"]));
  });

  it("default chain places Pollinations before Horde and skips HF stub", () => {
    const adapters = buildDefaultPublicTierChain();
    const ids = adapters.map((a) => a.id);
    expect(ids[0]).toBe("pollinations");
    expect(ids).toContain("horde");
    // HuggingFace stub is currently NOT included because
    // isHuggingFaceAnonymouslyAvailable() returns false.
    expect(ids).not.toContain("huggingface-free");
  });
});

import { describe, it, expect } from "vitest";
import { AgentBridge } from "../../src/core/agent-bridge.js";
import { ModelRouter } from "../../src/providers/model-router.js";
import { RateLimitManager } from "../../src/providers/rate-limiter.js";
import { AccountPool } from "../../src/providers/account-pool.js";
import type { ProviderAdapter, StreamChunk } from "../../src/providers/types.js";

describe("AgentBridge", () => {
  it("refuses explicitly selected local providers", async () => {
    const bridge = new AgentBridge({
      adapters: new Map(),
      router: new ModelRouter({ availableProviders: new Set(), ollamaModels: [] }),
      rateLimiter: new RateLimitManager([]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "do not run locally",
      provider: "ollama",
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.type).toBe("error");
    expect(chunks[0]?.content).toContain('Provider "ollama" is disabled');
  });

  it("rotates to the next account on rate limit before leaving the provider", async () => {
    const accountPool = new AccountPool();
    accountPool.addAccount({
      id: "openai-1",
      provider: "openai",
      token: "key-1",
      type: "api-key",
      priority: 1,
    });
    accountPool.addAccount({
      id: "openai-2",
      provider: "openai",
      token: "key-2",
      type: "api-key",
      priority: 2,
    });

    const adapter: ProviderAdapter = {
      id: "openai",
      name: "openai",
      transport: "chat_completions",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 128_000,
      },
      async *query(options) {
        if (options.authToken === "key-1") {
          yield {
            type: "error",
            content: "rate limit exceeded",
            provider: "openai",
          };
          return;
        }

        yield {
          type: "text",
          content: "success via second key",
          provider: "openai",
          model: "gpt-5.4",
        };
        yield {
          type: "done",
          content: "",
          provider: "openai",
          model: "gpt-5.4",
          tokensUsed: 42,
        };
      },
      async listModels() {
        return ["gpt-5.4"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([["openai", adapter]]),
      router: new ModelRouter({ availableProviders: new Set(["openai"]), ollamaModels: [] }),
      rateLimiter: new RateLimitManager(["openai"]),
      accountPool,
      defaultProvider: "openai",
      defaultModel: "gpt-5.4",
    });

    const chunks: Array<{ type: string; content: string }> = [];
    for await (const chunk of bridge.query({
      prompt: "hello",
      provider: "openai",
      model: "gpt-5.4",
    })) {
      chunks.push({ type: chunk.type, content: chunk.content });
    }

    expect(chunks.some((chunk) => chunk.type === "text" && chunk.content.includes("second key"))).toBe(true);
    expect(accountPool.getHealth("openai-1")?.rateLimitedUntil ?? 0).toBeGreaterThan(0);
    expect(accountPool.getHealth("openai-2")?.requestCount).toBe(1);
  });

  it("does not silently fall back when the caller explicitly selected a provider", async () => {
    let anthropicCalls = 0;
    const codexAdapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield {
          type: "error",
          content: "Codex API error (400): No tool call found for function call output",
          provider: "codex",
          stopReason: "error",
        };
      },
      async listModels() {
        return ["gpt-5.5"];
      },
      async isAvailable() {
        return true;
      },
    };
    const anthropicAdapter: ProviderAdapter = {
      id: "anthropic",
      name: "anthropic",
      transport: "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        anthropicCalls += 1;
        yield { type: "text", content: "fallback text", provider: "anthropic" };
      },
      async listModels() {
        return ["claude-sonnet-4-7"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([
        ["codex", codexAdapter],
        ["anthropic", anthropicAdapter],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["codex", "anthropic"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex", "anthropic"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "use codex only",
      provider: "codex",
      model: "gpt-5.5",
    })) {
      chunks.push(chunk);
    }

    expect(anthropicCalls).toBe(0);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.type).toBe("error");
    expect(chunks[0]?.provider).toBe("codex");
  });

  it("falls back from an explicitly selected provider when quota text says the provider is limited", async () => {
    let anthropicCalls = 0;
    const codexAdapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield {
          type: "text",
          content: "You've hit your limit · resets May 7 at 11am",
          provider: "codex",
        };
      },
      async listModels() {
        return ["gpt-5.5"];
      },
      async isAvailable() {
        return true;
      },
    };
    const anthropicAdapter: ProviderAdapter = {
      id: "anthropic",
      name: "anthropic",
      transport: "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        anthropicCalls += 1;
        yield { type: "text", content: "fallback answer", provider: "anthropic" };
        yield { type: "done", content: "", provider: "anthropic", model: "claude-sonnet-4-7" };
      },
      async listModels() {
        return ["claude-sonnet-4-7"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([
        ["codex", codexAdapter],
        ["anthropic", anthropicAdapter],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["codex", "anthropic"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex", "anthropic"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "use codex unless it is limited",
      provider: "codex",
      model: "gpt-5.5",
    })) {
      chunks.push(chunk);
    }

    expect(anthropicCalls).toBe(1);
    expect(chunks.some((chunk) => chunk.content.includes("hit your limit"))).toBe(false);
    expect(chunks.some((chunk) => chunk.type === "text" && chunk.provider === "anthropic")).toBe(true);
  });

  it("falls back from an explicitly selected provider when the adapter emits a structured rate-limit code", async () => {
    let anthropicCalls = 0;
    const codexAdapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield {
          type: "error",
          content: "upstream temporarily unavailable",
          code: "rate_limited",
          provider: "codex",
          model: "gpt-5.5",
        };
      },
      async listModels() {
        return ["gpt-5.5"];
      },
      async isAvailable() {
        return true;
      },
    };
    const anthropicAdapter: ProviderAdapter = {
      id: "anthropic",
      name: "anthropic",
      transport: "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        anthropicCalls += 1;
        yield {
          type: "text",
          content: "fallback answer",
          provider: "anthropic",
          model: "claude-sonnet-4-7",
        };
        yield { type: "done", content: "", provider: "anthropic", model: "claude-sonnet-4-7" };
      },
      async listModels() {
        return ["claude-sonnet-4-7"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([
        ["codex", codexAdapter],
        ["anthropic", anthropicAdapter],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["codex", "anthropic"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex", "anthropic"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "use codex unless it is limited",
      provider: "codex",
      model: "gpt-5.5",
    })) {
      chunks.push(chunk);
    }

    expect(anthropicCalls).toBe(1);
    expect(chunks.some((chunk) => chunk.content.includes("upstream temporarily unavailable"))).toBe(false);
    expect(chunks.some((chunk) => chunk.type === "text" && chunk.provider === "anthropic")).toBe(true);
  });

  it("does not leak synthetic limit text when every fallback provider is exhausted", async () => {
    const limited = (provider: "openai" | "anthropic"): ProviderAdapter => ({
      id: provider,
      name: provider,
      transport: provider === "openai" ? "chat_completions" : "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: provider === "anthropic",
        maxContextWindow: provider === "anthropic" ? 200_000 : 128_000,
      },
      async *query() {
        yield {
          type: "text",
          content: "You've hit your limit · resets May 7 at 11am",
          provider,
          model: provider === "anthropic" ? "<synthetic>" : "gpt-5.4",
        };
      },
      async listModels() {
        return provider === "anthropic" ? ["claude-sonnet-4-7"] : ["gpt-5.4"];
      },
      async isAvailable() {
        return true;
      },
    });

    const bridge = new AgentBridge({
      adapters: new Map([
        ["openai", limited("openai")],
        ["anthropic", limited("anthropic")],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["openai", "anthropic"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["openai", "anthropic"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "answer",
      provider: "anthropic",
      model: "claude-sonnet-4-7",
    })) {
      chunks.push(chunk);
    }

    expect(chunks.some((chunk) => chunk.type === "text")).toBe(false);
    expect(chunks.some((chunk) => chunk.content.includes("hit your limit"))).toBe(false);
    expect(chunks.at(-1)?.type).toBe("error");
    expect(chunks.at(-1)?.content).toContain("All providers exhausted");
  });

  it("does not send another provider's routed model to an explicit provider with no model", async () => {
    const seenModels: Array<string | undefined> = [];
    const anthropicAdapter: ProviderAdapter = {
      id: "anthropic",
      name: "anthropic",
      transport: "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield { type: "text", content: "wrong provider", provider: "anthropic" };
      },
      async listModels() {
        return ["claude-sonnet-4-7"];
      },
      async isAvailable() {
        return true;
      },
    };
    const openaiAdapter: ProviderAdapter = {
      id: "openai",
      name: "openai",
      transport: "chat_completions",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 128_000,
      },
      async *query(options) {
        seenModels.push(options.model);
        yield {
          type: "text",
          content: "openai answer",
          provider: "openai",
          model: "gpt-5.4",
        };
      },
      async listModels() {
        return ["gpt-5.4"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([
        ["anthropic", anthropicAdapter],
        ["openai", openaiAdapter],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["anthropic", "openai"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["anthropic", "openai"]),
    });

    for await (const _ of bridge.query({
      prompt: "Implement the smallest possible function",
      provider: "openai",
    })) {
      // Drain stream.
    }

    expect(seenModels).toEqual([undefined]);
  });

  it("falls back from an explicitly selected provider when it times out", async () => {
    let anthropicCalls = 0;
    const codexAdapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 128_000,
      },
      async *query() {
        yield {
          type: "error",
          content: "Codex error: request timeout after 30000ms",
          provider: "codex",
          model: "gpt-5.5",
        };
      },
      async listModels() {
        return ["gpt-5.5"];
      },
      async isAvailable() {
        return true;
      },
    };
    const anthropicAdapter: ProviderAdapter = {
      id: "anthropic",
      name: "anthropic",
      transport: "anthropic",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        anthropicCalls += 1;
        yield {
          type: "text",
          content: "fallback after outage",
          provider: "anthropic",
          model: "claude-sonnet-4-7",
        };
      },
      async listModels() {
        return ["claude-sonnet-4-7"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([
        ["codex", codexAdapter],
        ["anthropic", anthropicAdapter],
      ]),
      router: new ModelRouter({
        availableProviders: new Set(["codex", "anthropic"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex", "anthropic"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "use selected provider unless it is unavailable",
      provider: "codex",
      model: "gpt-5.5",
    })) {
      chunks.push(chunk);
    }

    expect(anthropicCalls).toBe(1);
    expect(chunks.some((chunk) => chunk.content.includes("timeout"))).toBe(false);
    expect(chunks.some((chunk) => chunk.type === "text" && chunk.provider === "anthropic")).toBe(true);
  });

  it("converts textual tool calls from native tool providers into structured tool_use chunks", async () => {
    const adapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield {
          type: "text",
          content:
            "I will do that.\n<tool_call><name>Bash</name><args><command>open ~/Downloads</command><timeout>120000</timeout></args></tool_call>\nDone.",
          provider: "codex",
          model: "gpt-5.3-codex",
        };
        yield {
          type: "done",
          content: "",
          provider: "codex",
          model: "gpt-5.3-codex",
        };
      },
      async listModels() {
        return ["gpt-5.3-codex"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([["codex", adapter]]),
      router: new ModelRouter({
        availableProviders: new Set(["codex"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "Open Downloads",
      provider: "codex",
      model: "gpt-5.3-codex",
      tools: [
        {
          name: "Bash",
          description: "Run a shell command",
          inputSchema: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
          },
        },
      ],
    })) {
      chunks.push(chunk);
    }

    expect(chunks.some((chunk) => chunk.type === "text" && chunk.content.includes("<tool_call>"))).toBe(false);
    const tool = chunks.find((chunk) => chunk.type === "tool_use");
    expect(tool?.toolName).toBe("Bash");
    expect(tool?.toolInput).toEqual({ command: "open ~/Downloads", timeout: "120000" });
    expect(chunks.at(-1)?.stopReason).toBe("tool_calls");
  });

  it("does not leak textual tool XML when the marker is split across text deltas", async () => {
    const text =
      "I will open your Downloads folder.\n<tool_call>\n  <name>Bash</name>\n  <args>\n    <command>open ~/Downloads</command>\n    <timeout>120000</timeout>\n  </args>\n</tool_call>\nDone.";
    const adapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        for (const char of text) {
          yield { type: "text", content: char, provider: "codex", model: "gpt-5.3-codex" };
        }
        yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
      },
      async listModels() {
        return ["gpt-5.3-codex"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([["codex", adapter]]),
      router: new ModelRouter({
        availableProviders: new Set(["codex"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "Open Downloads",
      provider: "codex",
      model: "gpt-5.3-codex",
      tools: [
        {
          name: "Bash",
          description: "Run a shell command",
          inputSchema: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
          },
        },
      ],
    })) {
      chunks.push(chunk);
    }

    expect(chunks.some((chunk) => chunk.type === "text" && chunk.content.includes("<"))).toBe(false);
    expect(chunks.find((chunk) => chunk.type === "tool_use")?.toolName).toBe("Bash");
  });

  it("parses explicit textual tool XML even when provider tools were not registered", async () => {
    const adapter: ProviderAdapter = {
      id: "codex",
      name: "codex",
      transport: "codex_responses",
      capabilities: {
        supportsComputerUse: false,
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        maxContextWindow: 200_000,
      },
      async *query() {
        yield {
          type: "text",
          content:
            "<tool_call><name>Bash</name><args><command>open ~/Downloads</command></args></tool_call>",
          provider: "codex",
          model: "gpt-5.3-codex",
        };
        yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
      },
      async listModels() {
        return ["gpt-5.3-codex"];
      },
      async isAvailable() {
        return true;
      },
    };

    const bridge = new AgentBridge({
      adapters: new Map([["codex", adapter]]),
      router: new ModelRouter({
        availableProviders: new Set(["codex"]),
        ollamaModels: [],
      }),
      rateLimiter: new RateLimitManager(["codex"]),
    });

    const chunks: StreamChunk[] = [];
    for await (const chunk of bridge.query({
      prompt: "Open Downloads",
      provider: "codex",
      model: "gpt-5.3-codex",
    })) {
      chunks.push(chunk);
    }

    expect(chunks.some((chunk) => chunk.type === "text" && chunk.content.includes("<tool_call>"))).toBe(false);
    expect(chunks.find((chunk) => chunk.type === "tool_use")?.toolInput).toEqual({
      command: "open ~/Downloads",
    });
  });
});

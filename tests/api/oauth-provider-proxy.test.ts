import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createCodexOAuthProxyAdapter,
  createOAuthProxyHandlers,
  persistOAuthProxyProviderOptIn,
} from "../../src/api/oauth-provider-proxy.js";
import type { ProviderAdapter, StreamChunk } from "../../src/providers/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("OAuth provider proxy handlers", () => {
  it("requires explicit provider opt-in before auth is considered available", async () => {
    const optInPath = tempOptInPath();
    const adapter = createCodexOAuthProxyAdapter({
      optInPath,
      adapter: fakeProviderAdapter([text("ignored"), done()]),
    });

    expect(adapter.isOptedIn()).toBe(false);
    expect(await adapter.isAuthenticated()).toBe(false);
  });

  it("lists only the active upstream provider models after opt-in", async () => {
    const optInPath = tempOptInPath();
    await persistOAuthProxyProviderOptIn("codex", true, optInPath);
    const adapter = createCodexOAuthProxyAdapter({
      optInPath,
      adapter: fakeProviderAdapter([done()], ["gpt-5.5", "gpt-5.4-mini"]),
    });
    const handlers = createOAuthProxyHandlers(adapter);

    const models = await handlers.models();

    expect(models.data.map((model) => model.id)).toEqual(["gpt-5.5", "gpt-5.4-mini"]);
    expect(models.data.every((model) => model.owned_by === "codex")).toBe(true);
  });

  it("converts OpenAI chat messages and multi-turn tool calls into provider context", async () => {
    const optInPath = tempOptInPath();
    await persistOAuthProxyProviderOptIn("codex", true, optInPath);
    let captured: unknown;
    const adapter = createCodexOAuthProxyAdapter({
      optInPath,
      adapter: fakeProviderAdapter([text("ok"), done()], ["gpt-5.5"], (options) => {
        captured = options;
      }),
    });
    const handlers = createOAuthProxyHandlers(adapter);

    const response = await handlers.request({
      model: "gpt-5.5",
      messages: [
        { role: "system", content: "Be direct." },
        { role: "user", content: "call tool" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "lookup", arguments: "{\"q\":\"wotann\"}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", name: "lookup", content: "result" },
        { role: "user", content: [{ type: "text", text: "continue" }] },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Search",
            parameters: { type: "object", properties: { q: { type: "string" } } },
          },
        },
      ],
    });

    expect(response.choices[0]?.message.content).toBe("ok");
    expect(captured).toMatchObject({
      prompt: "continue",
      systemPrompt: "Be direct.",
      messages: [
        { role: "user", content: "call tool" },
        {
          role: "assistant",
          content: "{\"q\":\"wotann\"}",
          toolName: "lookup",
          toolCallId: "call_1",
        },
        { role: "tool", content: "result", toolCallId: "call_1", toolName: "lookup" },
      ],
      tools: [{ name: "lookup", description: "Search" }],
    });
  });

  it("returns OpenAI tool_calls for non-streaming provider tool requests", async () => {
    const optInPath = tempOptInPath();
    await persistOAuthProxyProviderOptIn("codex", true, optInPath);
    const adapter = createCodexOAuthProxyAdapter({
      optInPath,
      adapter: fakeProviderAdapter([
        {
          type: "tool_use",
          content: "{\"path\":\"README.md\"}",
          toolName: "read_file",
          toolCallId: "call_read",
          toolInput: { path: "README.md" },
          stopReason: "tool_calls",
        },
        done("tool_calls"),
      ]),
    });
    const handlers = createOAuthProxyHandlers(adapter);

    const response = await handlers.request({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "read README" }],
    });

    expect(response.choices[0]?.finish_reason).toBe("tool_calls");
    expect(response.choices[0]?.message.tool_calls).toEqual([
      {
        id: "call_read",
        type: "function",
        function: { name: "read_file", arguments: "{\"path\":\"README.md\"}" },
      },
    ]);
  });

  it("emits OpenAI-compatible SSE chunks and preserves upstream errors without echoing prompts", async () => {
    const optInPath = tempOptInPath();
    await persistOAuthProxyProviderOptIn("codex", true, optInPath);
    const adapter = createCodexOAuthProxyAdapter({
      optInPath,
      adapter: fakeProviderAdapter([
        text("hello"),
        { type: "error", content: "Codex session expired", code: "auth_expired" },
      ]),
    });
    const handlers = createOAuthProxyHandlers(adapter);
    const chunks: unknown[] = [];

    await handlers.stream(
      {
        model: "gpt-5.5",
        stream: true,
        messages: [{ role: "user", content: "secret prompt body" }],
      },
      (chunk) => chunks.push(chunk),
    );

    expect(chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          object: "chat.completion.chunk",
          choices: [expect.objectContaining({ delta: { content: "hello" } })],
        }),
        expect.objectContaining({
          error: { message: "Codex session expired", type: "upstream_error", code: "auth_expired" },
        }),
      ]),
    );
    expect(JSON.stringify(chunks)).not.toContain("secret prompt body");
  });
});

function tempOptInPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotann-proxy-"));
  tempDirs.push(dir);
  return join(dir, "oauth-proxy-opt-in.json");
}

function fakeProviderAdapter(
  chunks: readonly StreamChunk[],
  models: readonly string[] = ["gpt-5.5"],
  onQuery?: (options: unknown) => void,
): ProviderAdapter {
  return {
    id: "codex",
    name: "codex",
    transport: "codex_responses",
    capabilities: {
      supportsComputerUse: false,
      supportsStreaming: true,
      supportsThinking: true,
      supportsToolCalling: true,
      supportsVision: false,
      maxContextWindow: 272_000,
    },
    async *query(options) {
      onQuery?.(options);
      for (const chunk of chunks) yield chunk;
    },
    listModels: async () => models,
    isAvailable: async () => true,
  };
}

function text(content: string): StreamChunk {
  return { type: "text", content, model: "gpt-5.5", provider: "codex" };
}

function done(stopReason: StreamChunk["stopReason"] = "stop"): StreamChunk {
  return {
    type: "done",
    content: "",
    model: "gpt-5.5",
    provider: "codex",
    stopReason,
    tokensUsed: 3,
    usage: { inputTokens: 1, outputTokens: 2 },
  };
}

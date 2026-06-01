/**
 * PROVIDER-AGNOSTIC TEST — exercises runRuntimeQuery aggregation,
 * token deltas, error capture. Provider/model are mock metadata; the
 * test verifies the aggregation logic, not provider-specific behavior.
 *
 * Wave DH-3: tier helper for the strong-tier mock.
 */
import { describe, expect, it, vi } from "vitest";
import { runRuntimeQuery } from "../../src/cli/runtime-query.js";
import type { RuntimeStatus } from "../../src/core/runtime.js";
import type { WotannQueryOptions } from "../../src/core/types.js";
import type { StreamChunk } from "../../src/providers/types.js";
import { getTierModel } from "../_helpers/model-tier.js";

const { provider: PROVIDER, model: MODEL } = getTierModel("balanced");

describe("runRuntimeQuery", () => {
  function createStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
    return {
      providers: [],
      activeProvider: "anthropic",
      hookCount: 14,
      middlewareLayers: 18,
      memoryEnabled: true,
      sessionId: "session-1",
      totalTokens: 0,
      totalCost: 0,
      currentMode: "default",
      traceEntries: 0,
      semanticIndexSize: 0,
      skillCount: 18,
      ...overrides,
    };
  }

  it("aggregates output and derives token/cost deltas from runtime status", async () => {
    const chunks: readonly StreamChunk[] = [
      { type: "text", content: "Hello ", provider: PROVIDER, model: MODEL },
      { type: "text", content: "world", provider: PROVIDER, model: MODEL, tokensUsed: 33 },
    ];
    const statuses = [
      createStatus({ totalTokens: 120, totalCost: 0.4 }),
      createStatus({ totalTokens: 153, totalCost: 0.46 }),
    ];

    const runtime = {
      getStatus: vi.fn(() => statuses.shift() ?? createStatus({ totalTokens: 153, totalCost: 0.46 })),
      query: vi.fn(async function* () {
        for (const chunk of chunks) yield chunk;
      }),
    };

    const textSink = vi.fn();
    const result = await runRuntimeQuery(runtime as never, { prompt: "hello" }, {
      onText: textSink,
    });

    expect(result.output).toBe("Hello world");
    expect(result.errors).toEqual([]);
    expect(result.tokensUsed).toBe(33);
    expect(result.costUsd).toBeCloseTo(0.06, 6);
    expect(result.provider).toBe(PROVIDER);
    expect(result.model).toBe(MODEL);
    expect(textSink).toHaveBeenCalledTimes(2);
  });

  it("registers CLI prompts as trusted local user input before querying", async () => {
    const registerUserTaintSource = vi.fn();
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      registerUserTaintSource,
      query: vi.fn(async function* () {
        yield { type: "text", content: "ok", provider: PROVIDER, model: MODEL } satisfies StreamChunk;
      }),
    };

    await runRuntimeQuery(runtime as never, { prompt: "local-user-prompt" });

    expect(registerUserTaintSource).toHaveBeenCalledOnce();
    expect(registerUserTaintSource).toHaveBeenCalledWith("local-user-prompt");
  });

  it("captures error chunks and falls back to chunk token usage when status delta is unchanged", async () => {
    const runtime = {
      getStatus: vi.fn(() => createStatus({ totalTokens: 10, totalCost: 0.02 })),
      query: vi.fn(async function* () {
        yield { type: "error", content: "No providers configured", provider: "anthropic" } satisfies StreamChunk;
        yield { type: "text", content: "partial", tokensUsed: 9, provider: "anthropic" } satisfies StreamChunk;
      }),
    };

    const errorSink = vi.fn();
    const result = await runRuntimeQuery(runtime as never, { prompt: "hello" }, {
      onError: errorSink,
    });

    expect(result.output).toBe("partial");
    expect(result.errors).toEqual(["No providers configured"]);
    expect(result.tokensUsed).toBe(9);
    expect(result.costUsd).toBe(0);
    expect(errorSink).toHaveBeenCalledTimes(1);
  });

  it("runs the shared agent loop instead of one-shot runtime.query when tools are requested", async () => {
    const seen: WotannQueryOptions[] = [];
    const runtime = {
      getStatus: vi.fn(() => createStatus({ totalTokens: 10, totalCost: 0.02 })),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        seen.push(opts);
        if (seen.length === 1) {
          yield {
            type: "tool_use",
            content: "",
            toolName: "DefinitelyUnknownTestTool",
            toolCallId: "call-1",
            toolInput: { value: 1 },
          } satisfies StreamChunk;
          yield { type: "done", content: "", stopReason: "tool_calls" } satisfies StreamChunk;
          return;
        }
        yield { type: "text", content: "finished after tool", provider: PROVIDER, model: MODEL } satisfies StreamChunk;
      }),
    };

    const toolSink = vi.fn();
    const result = await runRuntimeQuery(
      runtime as never,
      { prompt: "do the thing", model: MODEL, provider: PROVIDER },
      { onToolResult: toolSink },
    );

    expect(result.output).toBe("finished after tool");
    expect(runtime.query).toHaveBeenCalledTimes(2);
    expect(toolSink).toHaveBeenCalledTimes(1);
    expect(toolSink.mock.calls[0]?.[0]).toMatchObject({
      kind: "tool_result",
      toolCallId: "call-1",
      toolName: "DefinitelyUnknownTestTool",
    });
    expect(seen[1]?.context?.some((m) => m.role === "user" && m.content === "do the thing")).toBe(
      true,
    );
    expect(seen[1]?.context?.some((m) => m.role === "tool" && m.toolCallId === "call-1")).toBe(
      true,
    );
  });

  it("injects JSON Schema instructions and returns normalized structured output", async () => {
    let observed: WotannQueryOptions | undefined;
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        observed = opts;
        yield {
          type: "text",
          content: "{\"answer\":\"yes\",\"count\":2}",
          provider: PROVIDER,
          model: MODEL,
        } satisfies StreamChunk;
      }),
    };

    const result = await runRuntimeQuery(runtime as never, {
      prompt: "structured",
      jsonSchema: {
        type: "object",
        required: ["answer", "count"],
        additionalProperties: false,
        properties: {
          answer: { type: "string" },
          count: { type: "integer" },
        },
      },
      excludeDynamicSystemPromptSections: true,
    });

    expect(observed?.systemPrompt).toContain("[Structured Output]");
    expect(observed?.excludeDynamicSystemPromptSections).toBe(true);
    expect(result.structuredOutput).toEqual({ answer: "yes", count: 2 });
    expect(result.output).toBe('{\n  "answer": "yes",\n  "count": 2\n}');
    expect(result.errors).toEqual([]);
  });

  it("surfaces a validation error for schema-mismatched structured output", async () => {
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* () {
        yield {
          type: "text",
          content: "{\"answer\":42}",
          provider: PROVIDER,
          model: MODEL,
        } satisfies StreamChunk;
      }),
    };

    const errorSink = vi.fn();
    const result = await runRuntimeQuery(
      runtime as never,
      {
        prompt: "structured",
        jsonSchema: {
          type: "object",
          required: ["answer"],
          properties: { answer: { type: "string" } },
        },
      },
      { onError: errorSink },
    );

    expect(result.errors).toEqual(["$.answer must be a string"]);
    expect(result.structuredOutput).toBeUndefined();
    expect(errorSink).toHaveBeenCalledWith({
      type: "error",
      content: "$.answer must be a string",
    });
  });
});

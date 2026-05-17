/**
 * runAgent — caller-agnostic agent loop (MEGA-2 #43).
 *
 * The agentic control flow (iterate while the model requests tools)
 * historically lived only in the TUI (App.tsx); non-TUI surfaces
 * (daemon / RPC / CLI) hit runtime.query() directly and got one-shot
 * behavior. This module owns that loop so every surface is agentic.
 *
 * `query` and `executeTool` are injected so the loop is unit-testable
 * with real async-generator behavior (no runtime mocking).
 */
import type { AgentMessage, ProviderName, ToolDefinition, WotannQueryOptions } from "./types.js";
import type { StreamChunk } from "../providers/types.js";

export interface RunAgentOptions {
  readonly prompt: string;
  readonly context: readonly AgentMessage[];
  readonly model?: string;
  readonly provider?: ProviderName;
  readonly tools?: readonly ToolDefinition[];
  readonly maxIterations?: number;
  readonly signal?: AbortSignal;
  readonly query: (o: WotannQueryOptions) => AsyncGenerator<StreamChunk>;
  readonly executeTool: (name: string, input: Record<string, unknown>) => Promise<string>;
}

export async function* runAgent(opts: RunAgentOptions): AsyncGenerator<StreamChunk> {
  const maxIterations = opts.maxIterations ?? 8;
  let context: readonly AgentMessage[] = opts.context;
  let iteration = 0;

  while (iteration < maxIterations) {
    iteration++;
    let fullContent = "";
    let model: string | undefined;
    let provider: ProviderName | undefined;
    const pending: Array<{
      readonly toolName: string;
      readonly toolCallId: string;
      readonly toolInput: Record<string, unknown>;
    }> = [];

    for await (const chunk of opts.query({
      // Subsequent turns use a tiny anchor — the real request is
      // already in `context` (mirrors App.tsx:5321).
      prompt: iteration === 1 ? opts.prompt : "(tool results above — continue)",
      context,
      model: opts.model,
      provider: opts.provider,
      tools: opts.tools,
    })) {
      if (opts.signal?.aborted) break;
      if (chunk.type === "text") fullContent += chunk.content;
      if (chunk.model) model = chunk.model;
      if (chunk.provider) provider = chunk.provider;
      if (chunk.type === "tool_use" && chunk.toolName && chunk.toolCallId) {
        pending.push({
          toolName: chunk.toolName,
          toolCallId: chunk.toolCallId,
          toolInput: (chunk.toolInput ?? {}) as Record<string, unknown>,
        });
      }
      yield chunk;
    }

    // No tools requested (or aborted) → the model is done.
    if (pending.length === 0 || opts.signal?.aborted) return;

    // Grow context in codex round-trip order (assistant text →
    // assistant function_call items → function_call_output items).
    // Mirrors App.tsx:5439-5510; immutable (QB#1).
    if (fullContent.trim()) {
      context = [...context, { role: "assistant", content: fullContent, model, provider }];
    }
    context = [
      ...context,
      ...pending.map((c) => ({
        role: "assistant" as const,
        content: JSON.stringify(c.toolInput ?? {}),
        toolCallId: c.toolCallId,
        toolName: c.toolName,
        model,
        provider,
      })),
    ];
    for (const call of pending) {
      const result = await opts.executeTool(call.toolName, call.toolInput);
      context = [
        ...context,
        {
          role: "tool" as const,
          content: result,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
        },
      ];
    }
  }
}

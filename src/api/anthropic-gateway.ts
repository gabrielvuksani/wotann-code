/**
 * Anthropic Messages API gateway — speak the Anthropic API on top of
 * WOTANN's provider router.
 *
 * MOTIVATION
 *
 * Existing tools (Claude Code, Cursor, Continue) speak the Anthropic
 * Messages protocol natively. Today they hit api.anthropic.com
 * directly, paying per-token to Anthropic. With this gateway, they
 * can hit `http://localhost:8420/v1/messages` and WOTANN routes the
 * call to whichever provider is cheapest/free (Ollama, OpenRouter
 * free tier, Groq, Gemini free tier, etc.) while still returning
 * the response in Anthropic's expected format.
 *
 * The harness's middleware (memory injection, hooks, sandbox guards,
 * cost tracking) runs every call regardless of which provider serves
 * the response. Free-tier first-class becomes consumable by every
 * tool in the ecosystem.
 *
 * SUPPORTED
 *
 * - POST /v1/messages — non-streaming
 * - POST /v1/messages — streaming (SSE with Anthropic event types:
 *   message_start, content_block_start, content_block_delta,
 *   content_block_stop, message_delta, message_stop)
 * - Top-level `system` string OR array of system blocks
 * - User/assistant messages with string content OR array of typed
 *   blocks (text only — tool_use/tool_result fall through as text)
 *
 * NOT YET
 *
 * - Tool-use translation (function-call ↔ tool_use). For now,
 *   tool_use content blocks are stringified and treated as plain
 *   text — sufficient for chat use cases, not for IDE-driven
 *   tool-call workflows.
 * - Vision/image blocks (text-only for v1).
 * - Prompt caching (cache_control hints are silently dropped).
 *
 * Inspired by Alishahryar1/free-claude-code's proxy router.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

// ── Anthropic protocol types ───────────────────────────────

export interface AnthropicMessagesRequest {
  readonly model: string;
  readonly max_tokens: number;
  readonly messages: ReadonlyArray<AnthropicInputMessage>;
  readonly system?: string | ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly top_k?: number;
  readonly stream?: boolean;
  readonly stop_sequences?: ReadonlyArray<string>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AnthropicInputMessage {
  readonly role: "user" | "assistant";
  readonly content: string | ReadonlyArray<AnthropicContentBlock>;
}

export type AnthropicContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly type: "tool_result"; readonly tool_use_id: string; readonly content: string | unknown };

export interface AnthropicMessagesResponse {
  readonly id: string;
  readonly type: "message";
  readonly role: "assistant";
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly model: string;
  readonly stop_reason: "end_turn" | "max_tokens" | "stop_sequence" | "tool_use" | null;
  readonly stop_sequence: string | null;
  readonly usage: { readonly input_tokens: number; readonly output_tokens: number };
}

// ── OpenAI-compatible bridge type (matches server.ts) ──────

interface OpenAIChatRequest {
  readonly model: string;
  readonly messages: ReadonlyArray<{
    readonly role: "system" | "user" | "assistant" | "tool";
    readonly content: string | null;
    readonly name?: string;
    readonly tool_call_id?: string;
  }>;
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly stream?: boolean;
}

interface OpenAIChatResponse {
  readonly id: string;
  readonly choices: ReadonlyArray<{
    readonly index: number;
    readonly message: { readonly role: "assistant"; readonly content: string | null };
    readonly finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }>;
  readonly usage: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
  };
  readonly model: string;
}

interface OpenAIStreamChunk {
  readonly choices: ReadonlyArray<{
    readonly delta: {
      readonly content?: string;
      readonly role?: "assistant";
      readonly tool_calls?: readonly unknown[];
    };
    readonly finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null;
  }>;
}

export type AnthropicHandler = (req: OpenAIChatRequest) => Promise<OpenAIChatResponse>;
export type AnthropicStreamHandler = (
  req: OpenAIChatRequest,
  write: (chunk: OpenAIStreamChunk) => void,
) => Promise<void>;

// ── Translation: Anthropic → OpenAI ────────────────────────

function flattenAnthropicContent(content: AnthropicInputMessage["content"]): string {
  if (typeof content === "string") return content;
  // Concatenate text blocks. tool_use/tool_result are stringified to
  // JSON so the underlying provider sees something deterministic
  // even if it can't natively represent them.
  return content
    .map((b) => {
      if (b.type === "text") return b.text;
      if (b.type === "tool_use") return `<tool_use id=${b.id} name=${b.name}>${JSON.stringify(b.input)}</tool_use>`;
      if (b.type === "tool_result") {
        const c = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        return `<tool_result id=${b.tool_use_id}>${c}</tool_result>`;
      }
      return "";
    })
    .join("\n");
}

function flattenSystem(system: AnthropicMessagesRequest["system"]): string | null {
  if (!system) return null;
  if (typeof system === "string") return system;
  return system.map((b) => b.text).join("\n");
}

export function translateAnthropicToOpenAI(req: AnthropicMessagesRequest): OpenAIChatRequest {
  const messages: Array<OpenAIChatRequest["messages"][number]> = [];
  const sys = flattenSystem(req.system);
  if (sys) messages.push({ role: "system", content: sys });
  for (const m of req.messages) {
    messages.push({ role: m.role, content: flattenAnthropicContent(m.content) });
  }
  const result: OpenAIChatRequest = {
    model: req.model,
    messages,
    max_tokens: req.max_tokens,
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.stream !== undefined ? { stream: req.stream } : {}),
  };
  return result;
}

// ── Translation: OpenAI → Anthropic ────────────────────────

export function translateOpenAIToAnthropic(
  openaiResp: OpenAIChatResponse,
  requestedModel: string,
): AnthropicMessagesResponse {
  const choice = openaiResp.choices[0];
  const content = choice?.message?.content ?? "";
  const stopReason: AnthropicMessagesResponse["stop_reason"] =
    choice?.finish_reason === "length" ? "max_tokens" :
    choice?.finish_reason === "tool_calls" ? "tool_use" :
    choice?.finish_reason === "stop" ? "end_turn" : null;

  return {
    id: openaiResp.id || `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: content }],
    model: openaiResp.model || requestedModel,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: openaiResp.usage?.prompt_tokens ?? 0,
      output_tokens: openaiResp.usage?.completion_tokens ?? 0,
    },
  };
}

// ── Anthropic SSE events ───────────────────────────────────

export interface AnthropicSSEMessageStart {
  readonly type: "message_start";
  readonly message: Omit<AnthropicMessagesResponse, "content"> & {
    readonly content: ReadonlyArray<unknown>;
  };
}
export interface AnthropicSSEContentBlockStart {
  readonly type: "content_block_start";
  readonly index: number;
  readonly content_block: { readonly type: "text"; readonly text: string };
}
export interface AnthropicSSEContentBlockDelta {
  readonly type: "content_block_delta";
  readonly index: number;
  readonly delta: { readonly type: "text_delta"; readonly text: string };
}
export interface AnthropicSSEContentBlockStop {
  readonly type: "content_block_stop";
  readonly index: number;
}
export interface AnthropicSSEMessageDelta {
  readonly type: "message_delta";
  readonly delta: {
    readonly stop_reason: AnthropicMessagesResponse["stop_reason"];
    readonly stop_sequence: string | null;
  };
  readonly usage: { readonly output_tokens: number };
}
export interface AnthropicSSEMessageStop {
  readonly type: "message_stop";
}
export type AnthropicSSEEvent =
  | AnthropicSSEMessageStart
  | AnthropicSSEContentBlockStart
  | AnthropicSSEContentBlockDelta
  | AnthropicSSEContentBlockStop
  | AnthropicSSEMessageDelta
  | AnthropicSSEMessageStop;

// ── Top-level handler ──────────────────────────────────────

/**
 * Parse + validate an Anthropic /v1/messages request body. Throws
 * on missing required fields with an Anthropic-style error envelope
 * (`{ type: "error", error: { type, message } }`).
 */
export function parseAnthropicRequest(body: string): AnthropicMessagesRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new GatewayError("invalid_request_error", "request body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new GatewayError("invalid_request_error", "request body must be an object");
  }
  const o = parsed as Record<string, unknown>;
  if (typeof o["model"] !== "string") throw new GatewayError("invalid_request_error", "model is required");
  if (typeof o["max_tokens"] !== "number") throw new GatewayError("invalid_request_error", "max_tokens is required");
  if (!Array.isArray(o["messages"]) || o["messages"].length === 0)
    throw new GatewayError("invalid_request_error", "messages must be a non-empty array");
  return parsed as AnthropicMessagesRequest;
}

/** Anthropic-style error envelope. */
export class GatewayError extends Error {
  constructor(
    public readonly errorType: string,
    message: string,
  ) {
    super(message);
  }
  toEnvelope(): { type: "error"; error: { type: string; message: string } } {
    return { type: "error", error: { type: this.errorType, message: this.message } };
  }
}

// ── HTTP route handlers ────────────────────────────────────

export async function handleMessagesRequest(
  req: IncomingMessage,
  res: ServerResponse,
  handlers: {
    request: AnthropicHandler | null;
    stream: AnthropicStreamHandler | null;
  },
): Promise<void> {
  let body = "";
  for await (const chunk of req) body += chunk;

  let parsed: AnthropicMessagesRequest;
  try {
    parsed = parseAnthropicRequest(body);
  } catch (err) {
    if (err instanceof GatewayError) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify(err.toEnvelope()));
      return;
    }
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: {
          type: "invalid_request_error",
          message: err instanceof Error ? err.message : String(err),
        },
      }),
    );
    return;
  }

  const openai = translateAnthropicToOpenAI(parsed);

  if (parsed.stream) {
    if (!handlers.stream) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: { type: "api_error", message: "Streaming handler not configured" },
        }),
      );
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const messageId = `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    let outputTokens = 0;
    let firstDelta = true;
    let finishReason: OpenAIStreamChunk["choices"][number]["finish_reason"] = null;

    const writeEvent = (e: AnthropicSSEEvent): void => {
      res.write(`event: ${e.type}\n`);
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    };

    writeEvent({
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        content: [],
        model: parsed.model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });

    await handlers.stream(openai, (chunk) => {
      const text = chunk.choices[0]?.delta?.content ?? "";
      if (chunk.choices[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
      if (text.length === 0) return;
      if (firstDelta) {
        writeEvent({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        });
        firstDelta = false;
      }
      writeEvent({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      });
      outputTokens += Math.max(1, Math.ceil(text.length / 4));
    });

    if (!firstDelta) writeEvent({ type: "content_block_stop", index: 0 });
    const stopReason: AnthropicMessagesResponse["stop_reason"] =
      finishReason === "length" ? "max_tokens" :
      finishReason === "stop" ? "end_turn" : "end_turn";
    writeEvent({
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: outputTokens },
    });
    writeEvent({ type: "message_stop" });
    res.end();
    return;
  }

  if (!handlers.request) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: { type: "api_error", message: "Request handler not configured" },
      }),
    );
    return;
  }

  try {
    const openaiResp = await handlers.request(openai);
    const anthropicResp = translateOpenAIToAnthropic(openaiResp, parsed.model);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(anthropicResp));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: {
          type: "api_error",
          message: err instanceof Error ? err.message : String(err),
        },
      }),
    );
  }
}

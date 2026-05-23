import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import type { AgentMessage } from "../core/types.js";
import { readCodexToken, createCodexAdapter } from "../providers/codex-adapter.js";
import type {
  ProviderAdapter,
  StreamChunk as ProviderStreamChunk,
  ToolSchema,
} from "../providers/types.js";
import { atomicWriteJson } from "../utils/atomic-write.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionToolCall,
  ModelListResponse,
  StreamChunk,
} from "./server.js";

export const DEFAULT_OAUTH_PROXY_PORT = 8645;
export const DEFAULT_OAUTH_PROXY_HOST = "127.0.0.1";

const OPT_IN_FILE = "oauth-proxy-opt-in.json";
const OPENAI_EPOCH_CREATED = Math.floor(Date.now() / 1000);

export interface OAuthProxyProviderState {
  readonly enabled: boolean;
  readonly enabledAt?: string;
}

export interface OAuthProxyOptInState {
  readonly providers?: Readonly<Record<string, OAuthProxyProviderState>>;
}

export interface OAuthProxyAdapter {
  readonly name: string;
  readonly displayName: string;
  readonly authHint: string;
  isOptedIn(): boolean;
  isAuthenticated(): Promise<boolean>;
  listModels(): Promise<readonly string[]>;
  query(options: OAuthProxyQueryOptions): AsyncGenerator<ProviderStreamChunk>;
}

export interface OAuthProxyQueryOptions {
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly messages: readonly AgentMessage[];
  readonly model: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly tools?: readonly ToolSchema[];
}

export interface OAuthProxyHandlers {
  request(req: ChatCompletionRequest): Promise<ChatCompletionResponse>;
  stream(req: ChatCompletionRequest, write: (chunk: StreamChunk) => void): Promise<void>;
  models(): Promise<ModelListResponse>;
  health(): Promise<{
    readonly status: "ok" | "auth_required" | "opt_in_required";
    readonly upstream: string;
    readonly authenticated: boolean;
    readonly optedIn: boolean;
  }>;
}

export function resolveOAuthProxyOptInPath(pathOverride?: string): string {
  return pathOverride ?? resolveWotannHomeSubdir(OPT_IN_FILE);
}

export function readOAuthProxyOptIn(pathOverride?: string): OAuthProxyOptInState {
  const path = resolveOAuthProxyOptInPath(pathOverride);
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, "utf-8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as OAuthProxyOptInState;
  return parsed && typeof parsed === "object" ? parsed : {};
}

export function isOAuthProxyProviderOptedIn(provider: string, pathOverride?: string): boolean {
  const state = readOAuthProxyOptIn(pathOverride);
  return state.providers?.[provider]?.enabled === true;
}

export async function persistOAuthProxyProviderOptIn(
  provider: string,
  enabled: boolean,
  pathOverride?: string,
): Promise<{ readonly path: string; readonly enabled: boolean }> {
  const path = resolveOAuthProxyOptInPath(pathOverride);
  const previous = existsSync(path) ? readOAuthProxyOptIn(path) : {};
  await atomicWriteJson(path, {
    ...previous,
    providers: {
      ...(previous.providers ?? {}),
      [provider]: {
        enabled,
        enabledAt: enabled ? new Date().toISOString() : undefined,
      },
    },
  });
  return { path, enabled };
}

export function createCodexOAuthProxyAdapter(options: {
  readonly optInPath?: string;
  readonly adapter?: ProviderAdapter;
} = {}): OAuthProxyAdapter {
  const adapter = options.adapter ?? createCodexAdapter();
  const usingInjectedAdapter = options.adapter !== undefined;
  return {
    name: "codex",
    displayName: "OpenAI Codex / ChatGPT subscription",
    authHint: "Run `codex login`, then `wotann login codex`, then `wotann proxy enable codex`.",
    isOptedIn: () => isOAuthProxyProviderOptedIn("codex", options.optInPath),
    isAuthenticated: async () => {
      if (!isOAuthProxyProviderOptedIn("codex", options.optInPath)) return false;
      return (usingInjectedAdapter || readCodexToken() !== null) && (await adapter.isAvailable());
    },
    listModels: async () => {
      if (!isOAuthProxyProviderOptedIn("codex", options.optInPath)) return [];
      return adapter.listModels();
    },
    query: (queryOptions) =>
      adapter.query({
        prompt: queryOptions.prompt,
        systemPrompt: queryOptions.systemPrompt,
        messages: queryOptions.messages,
        model: queryOptions.model,
        maxTokens: queryOptions.maxTokens,
        temperature: queryOptions.temperature,
        tools: queryOptions.tools,
        reasoningEffort: "low",
      }),
  };
}

export function createOAuthProxyAdapter(
  name: string,
  options: { readonly optInPath?: string } = {},
): OAuthProxyAdapter {
  if (name === "codex") return createCodexOAuthProxyAdapter(options);
  if (name === "anthropic") {
    throw new Error(
      "Anthropic subscription proxy is not supported. Use an Anthropic API key with `wotann serve`, or explicitly enable the official SDK bridge for personal local use.",
    );
  }
  throw new Error(`Unknown OAuth proxy provider: ${name}`);
}

export function listOAuthProxyProviders(options: {
  readonly optInPath?: string;
} = {}): readonly {
  readonly name: string;
  readonly displayName: string;
  readonly optedIn: boolean;
  readonly supported: boolean;
  readonly note?: string;
}[] {
  return [
    {
      name: "codex",
      displayName: "OpenAI Codex / ChatGPT subscription",
      optedIn: isOAuthProxyProviderOptedIn("codex", options.optInPath),
      supported: true,
    },
    {
      name: "anthropic",
      displayName: "Anthropic Claude subscription",
      optedIn: false,
      supported: false,
      note: "Raw subscription-token proxying is intentionally unsupported; use official SDK bridge opt-in or API key.",
    },
  ];
}

export function createOAuthProxyHandlers(adapter: OAuthProxyAdapter): OAuthProxyHandlers {
  async function assertReady(): Promise<void> {
    if (!adapter.isOptedIn()) {
      throw new OAuthProxyError(
        "opt_in_required",
        `${adapter.displayName} proxy is disabled. ${adapter.authHint}`,
      );
    }
    if (!(await adapter.isAuthenticated())) {
      throw new OAuthProxyError("auth_required", `${adapter.displayName} is not authenticated. ${adapter.authHint}`);
    }
  }

  return {
    request: async (req) => {
      await assertReady();
      const normalized = normalizeOpenAIRequest(req);
      let content = "";
      const toolCalls: ChatCompletionToolCall[] = [];
      let finishReason: "stop" | "length" | "tool_calls" | "content_filter" = "stop";
      let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

      for await (const chunk of adapter.query(normalized)) {
        if (chunk.type === "text") content += chunk.content;
        else if (chunk.type === "tool_use") {
          toolCalls.push(providerToolChunkToOpenAIToolCall(chunk, toolCalls.length));
          finishReason = "tool_calls";
        } else if (chunk.type === "done") {
          finishReason = mapStopReason(chunk.stopReason);
          usage = usageFromProviderChunk(chunk);
        } else if (chunk.type === "error") {
          throw new OAuthProxyError(chunk.code ?? "upstream_error", chunk.content);
        }
      }

      return {
        id: `chatcmpl-${randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: req.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: toolCalls.length > 0 && content.length === 0 ? null : content,
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      };
    },

    stream: async (req, write) => {
      await assertReady();
      const normalized = normalizeOpenAIRequest(req);
      const id = `chatcmpl-${randomUUID()}`;
      const created = Math.floor(Date.now() / 1000);
      write(openAIStreamChunk({ id, created, model: req.model, delta: { role: "assistant" } }));

      let finishReason: "stop" | "length" | "tool_calls" | "content_filter" = "stop";
      let toolIndex = 0;
      for await (const chunk of adapter.query(normalized)) {
        if (chunk.type === "text" && chunk.content.length > 0) {
          write(openAIStreamChunk({ id, created, model: req.model, delta: { content: chunk.content } }));
        } else if (chunk.type === "tool_use") {
          write(
            openAIStreamChunk({
              id,
              created,
              model: req.model,
              delta: { tool_calls: [providerToolChunkToOpenAIToolCall(chunk, toolIndex)] },
            }),
          );
          toolIndex += 1;
          finishReason = "tool_calls";
        } else if (chunk.type === "done") {
          finishReason = mapStopReason(chunk.stopReason);
        } else if (chunk.type === "error") {
          write({
            id,
            object: "chat.completion.chunk",
            created,
            model: req.model,
            choices: [],
            error: {
              message: chunk.content,
              type: "upstream_error",
              code: chunk.code,
            },
          });
          return;
        }
      }

      write(openAIStreamChunk({ id, created, model: req.model, delta: {}, finishReason }));
    },

    models: async () => {
      await assertReady();
      const models = await adapter.listModels();
      return {
        object: "list",
        data: models.map((model) => ({
          id: model,
          object: "model",
          created: OPENAI_EPOCH_CREATED,
          owned_by: adapter.name,
        })),
      };
    },

    health: async () => {
      const optedIn = adapter.isOptedIn();
      const authenticated = optedIn ? await adapter.isAuthenticated() : false;
      return {
        status: optedIn ? (authenticated ? "ok" : "auth_required") : "opt_in_required",
        upstream: adapter.displayName,
        authenticated,
        optedIn,
      };
    },
  };
}

class OAuthProxyError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function normalizeOpenAIRequest(req: ChatCompletionRequest): OAuthProxyQueryOptions {
  const lastUserIndex = findLastUserMessageIndex(req.messages);
  const prompt =
    lastUserIndex >= 0
      ? flattenContent(req.messages[lastUserIndex]?.content ?? "")
      : flattenContent(req.messages.at(-1)?.content ?? "");
  const systemPrompt = req.messages
    .filter((msg) => msg.role === "system")
    .map((msg) => flattenContent(msg.content))
    .filter((text) => text.length > 0)
    .join("\n\n");

  const contextMessages = req.messages
    .slice(0, lastUserIndex >= 0 ? lastUserIndex : Math.max(0, req.messages.length - 1))
    .filter((msg) => msg.role !== "system")
    .flatMap((msg): AgentMessage[] => {
      const content = flattenContent(msg.content);
      if (msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
        const out: AgentMessage[] = [];
        if (content.length > 0) out.push({ role: "assistant", content });
        for (const call of msg.tool_calls) {
          out.push({
            role: "assistant",
            content: call.function.arguments,
            toolName: call.function.name,
            toolCallId: call.id,
          });
        }
        return out;
      }
      return [
        {
          role: msg.role,
          content,
          ...(msg.tool_call_id ? { toolCallId: msg.tool_call_id } : {}),
          ...(msg.name ? { toolName: msg.name } : {}),
        },
      ];
    });

  return {
    prompt,
    messages: contextMessages,
    model: req.model,
    systemPrompt: systemPrompt.length > 0 ? systemPrompt : undefined,
    maxTokens: req.max_tokens,
    temperature: req.temperature,
    tools: req.tools?.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description ?? "",
      inputSchema: tool.function.parameters ?? { type: "object", properties: {} },
    })),
  };
}

function findLastUserMessageIndex(
  messages: ChatCompletionRequest["messages"],
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

function flattenContent(content: ChatCompletionRequest["messages"][number]["content"]): string {
  if (content === null) return "";
  if (typeof content === "string") return content;
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      return `[image attached: ${part.image_url.url.slice(0, 80)}]`;
    })
    .join("\n");
}

function providerToolChunkToOpenAIToolCall(
  chunk: ProviderStreamChunk,
  index: number,
): ChatCompletionToolCall {
  return {
    id: chunk.toolCallId ?? `call_${index}`,
    type: "function",
    function: {
      name: chunk.toolName ?? "unknown",
      arguments: JSON.stringify(chunk.toolInput ?? {}),
    },
  };
}

function mapStopReason(
  reason: ProviderStreamChunk["stopReason"],
): "stop" | "length" | "tool_calls" | "content_filter" {
  if (reason === "max_tokens") return "length";
  if (reason === "tool_calls") return "tool_calls";
  if (reason === "content_filter") return "content_filter";
  return "stop";
}

function usageFromProviderChunk(chunk: ProviderStreamChunk): ChatCompletionResponse["usage"] {
  const promptTokens = chunk.usage?.inputTokens ?? 0;
  const completionTokens = chunk.usage?.outputTokens ?? 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: chunk.tokensUsed ?? promptTokens + completionTokens,
  };
}

function openAIStreamChunk(input: {
  readonly id: string;
  readonly created: number;
  readonly model: string;
  readonly delta: StreamChunk["choices"][number]["delta"];
  readonly finishReason?: StreamChunk["choices"][number]["finish_reason"];
}): StreamChunk {
  return {
    id: input.id,
    object: "chat.completion.chunk",
    created: input.created,
    model: input.model,
    choices: [
      {
        index: 0,
        delta: input.delta,
        finish_reason: input.finishReason ?? null,
      },
    ],
  };
}

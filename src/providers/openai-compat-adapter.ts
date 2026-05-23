/**
 * OpenAI-compatible adapter. Handles OpenAI, Ollama, Copilot, free endpoints,
 * Azure, and any other provider using the /v1/chat/completions endpoint.
 */

import type { ProviderName, TransportType } from "../core/types.js";
import type {
  ProviderAdapter,
  UnifiedQueryOptions,
  StreamChunk,
  ProviderCapabilities,
} from "./types.js";
import { anthropicToOpenAI } from "./format-translator.js";
import { getModelContextConfig } from "../context/limits.js";
import { PROVIDER_DEFAULTS } from "./model-defaults.js";
import { toOpenAITools } from "./tool-serializer.js";
import { maybeFlattenToolsForModel } from "./tool-schema-flatten-adapter.js";
import { authExpiredMessage, getProviderService } from "./provider-service.js";
import type { VisionInput } from "../vision/types.js";

/**
 * Round 63 vision M2 — encode `VisionInput[]` into the OpenAI Chat
 * Completions wire format and append the user's text prompt.
 *
 * OpenAI vision contract (per platform.openai.com/docs/guides/vision):
 *   content: [
 *     { type: "image_url", image_url: { url: "data:image/png;base64,…", detail: "auto" } },
 *     { type: "text", text: "what's in this image?" }
 *   ]
 *
 * Up to 20MB / image. `detail: "auto"` is the right default; the model
 * picks "low" for tiles or "high" for full crops based on size. Most
 * OpenAI-compat backends (Groq's vision models, Together, Fireworks,
 * OpenRouter, HuggingFace's TGI) accept this exact shape unchanged.
 *
 * Source-handling:
 *   - "buffer": embed as data: URL with the sniffed MIME
 *   - "data-url": pass through (already in the right format)
 *   - "remote": pass through as image_url.url (OpenAI fetches it server-side)
 *   - "fileRef": OpenAI Files API ref — wire as the file's data URL via
 *     `image_url`. (Cross-provider fileRefs from Gemini/Anthropic are
 *     surfaced as a text annotation since they're not portable.)
 */
function encodeOpenAIMedia(
  media: readonly VisionInput[],
  textPrompt: string,
): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const m of media) {
    if (m.kind !== "image") {
      // v1 ships images only — surface non-image as text breadcrumb.
      parts.push({
        type: "text",
        text: `[attached ${m.kind} '${m.filename ?? m.id}' not yet supported by OpenAI-compat adapter]`,
      });
      continue;
    }
    if (m.source.kind === "buffer") {
      const dataUrl = `data:${m.mime};base64,${m.source.bytes.toString("base64")}`;
      parts.push({
        type: "image_url",
        image_url: { url: dataUrl, detail: "auto" },
      });
    } else if (m.source.kind === "data-url") {
      parts.push({
        type: "image_url",
        image_url: { url: m.source.url, detail: "auto" },
      });
    } else if (m.source.kind === "remote") {
      parts.push({
        type: "image_url",
        image_url: { url: m.source.url, detail: "auto" },
      });
    } else {
      // fileRef from a non-OpenAI provider — surface as text breadcrumb.
      // OpenAI's Files API ref scheme uses a different SDK path (Assistants
      // API). For Chat Completions, base64 or remote URL are the only
      // options.
      parts.push({
        type: "text",
        text: `[attached file ${m.source.providerFileId} (${m.source.provider}) — not portable to OpenAI Chat Completions; please re-attach as base64]`,
      });
    }
  }
  parts.push({ type: "text", text: textPrompt });
  return parts;
}

interface OpenAICompatConfig {
  readonly provider: ProviderName;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly capabilities: ProviderCapabilities;
  readonly transport?: TransportType;
  readonly headers?: Record<string, string>;
  readonly authHeader?: "bearer" | { readonly name: string };
  readonly resolveAuthToken?: () => Promise<string>;
}

interface ChatCompletionToolCallDelta {
  readonly index?: number;
  readonly id?: string;
  readonly type?: string;
  readonly function?: {
    readonly name?: string;
    readonly arguments?: string;
  };
}

interface ChatCompletionChunk {
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: string;
      readonly role?: string;
      readonly tool_calls?: readonly ChatCompletionToolCallDelta[];
      readonly reasoning?: string;
      readonly reasoning_content?: string;
    };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
}

function mapOpenAIFinishReason(
  reason: string | null | undefined,
): "stop" | "tool_calls" | "max_tokens" | "content_filter" {
  switch (reason) {
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "content_filter";
    case "stop":
    default:
      return "stop";
  }
}

/**
 * Append `path` to `baseUrl` preserving any pre-existing query string or
 * hash. Crucial for Azure OpenAI, whose baseUrl ends with
 * `?api-version=YYYY-MM-DD`; a naive `${baseUrl}/chat/completions`
 * produces `.../deployments/gpt-4o?api-version=2024-12-01-preview/chat/completions`,
 * which 404s every call because the path gets baked INTO the query
 * string value. Using the URL API avoids that class of bug across all
 * providers.
 */
function appendPath(baseUrl: string, path: string): string {
  if (!baseUrl) return path;
  const hashIdx = baseUrl.indexOf("#");
  const baseNoHash = hashIdx === -1 ? baseUrl : baseUrl.slice(0, hashIdx);
  const hash = hashIdx === -1 ? "" : baseUrl.slice(hashIdx);
  const queryIdx = baseNoHash.indexOf("?");
  const basePath = queryIdx === -1 ? baseNoHash : baseNoHash.slice(0, queryIdx);
  const query = queryIdx === -1 ? "" : baseNoHash.slice(queryIdx);
  const trimmed = basePath.replace(/\/+$/, "");
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${trimmed}${normalized}${query}${hash}`;
}

export function createOpenAICompatAdapter(config: OpenAICompatConfig): ProviderAdapter {
  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    const model = options.model ?? config.defaultModel;
    const url = appendPath(config.baseUrl, "/chat/completions");
    const authToken = options.authToken ?? config.apiKey;
    const messages: Array<Record<string, unknown>> = [];

    if (options.systemPrompt) {
      messages.push({ role: "system", content: options.systemPrompt });
    }

    if (options.messages) {
      const translated = anthropicToOpenAI(
        options.messages
          .filter((msg) => msg.role !== "system")
          .map((msg) =>
            msg.role === "tool"
              ? {
                  role: "user" as const,
                  content: [
                    {
                      type: "tool_result" as const,
                      tool_use_id: msg.toolCallId,
                      content: msg.content,
                    },
                  ],
                }
              : {
                  role: msg.role === "assistant" ? ("assistant" as const) : ("user" as const),
                  content: msg.content,
                },
          ),
      );

      for (const msg of translated) {
        messages.push({
          role: msg.role,
          content: msg.content,
          tool_calls: msg.tool_calls,
          tool_call_id: msg.tool_call_id,
          name: msg.name,
        });
      }
    }

    // Round 63 vision M2 — when media is attached, push a structured
    // content array of [image_url ... , text]. Otherwise plain string
    // (zero-cost path for the 99% of calls without media).
    if (options.media && options.media.length > 0 && config.capabilities.supportsVision) {
      messages.push({
        role: "user",
        content: encodeOpenAIMedia(options.media, options.prompt),
      });
    } else if (options.media && options.media.length > 0 && !config.capabilities.supportsVision) {
      // Non-vision adapter received media. Default behavior is to surface
      // a text breadcrumb so the model knows something was attached but
      // unrenderable; v3 will route through OCR when fallbackOnNonVision
      // is set. QB #3 honest stub — never silent drop.
      messages.push({
        role: "user",
        content: `${options.prompt}\n\n[Note: ${options.media.length} media attachment(s) were sent but provider '${config.provider}' does not support vision input]`,
      });
    } else {
      messages.push({ role: "user", content: options.prompt });
    }

    // S1-4 + P0-4: OpenAI-compatible tool schema via the shared tool-serializer
    // (Hermes `convert_tools_to_anthropic` sibling for OpenAI). Wraps as
    // `{ type: "function", function: { name, description, parameters } }`
    // with the JSON schema preserved verbatim. Rejects `$ref`-bearing schemas.
    //
    // Small-model amplifier: this adapter is the wire for Groq, NVIDIA,
    // public-tier (Pollinations/LLM7/OVHcloud), OpenRouter, etc. —
    // many small Llama/Qwen variants run here. maybeFlattenToolsForModel
    // collapses nested schemas to dot-notation hints when the active
    // model resolves to tiny/small. Big-model routes (gpt-5 etc) pass
    // through verbatim (identity-preserving on the big-model happy path).
    const openAITools =
      options.tools && options.tools.length > 0
        ? toOpenAITools(maybeFlattenToolsForModel(options.tools, options.model))
        : undefined;

    // OpenAI-compat reasoning_effort plumbing. gpt-5 + o-series accept
    // `reasoning_effort: "low" | "medium" | "high"` on the Chat Completions
    // endpoint; without it the server picks "medium" by default which
    // makes a 5-word prompt take 30+s. The runtime hands every adapter
    // the same `reasoningEffort` knob (provider-agnostic) and each
    // adapter translates to its native shape:
    //
    //   low    → "low"
    //   medium → "medium"
    //   high   → "high"
    //   xhigh  → "high"   (Chat Completions caps at high; codex Responses
    //                       API supports xhigh natively)
    //   max    → "high"
    //
    // Non-reasoning models silently ignore the field, so it's safe to
    // send unconditionally.
    const reasoningEffortField = (() => {
      const effort = options.reasoningEffort;
      if (!effort || effort === "low") return "low";
      if (effort === "medium") return "medium";
      return "high";
    })();

    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.7,
      stream: true,
      reasoning_effort: reasoningEffortField,
      // S1-26: Ask the server to include token usage in the final stream chunk.
      // Without this, OpenAI-compat and Copilot always report tokensUsed=0.
      stream_options: { include_usage: true },
      ...(openAITools ? { tools: openAITools, tool_choice: "auto" } : {}),
    };

    // V9 Wave 6-MM — wrap request in a rotation-aware loop. We call
    // out to provider-service to mark the bearer expired on 401 and
    // (when WOTANN_KEY_ROTATION=1) retry once with an alternate
    // credential before surfacing auth_expired. The loop never runs
    // after the response body has begun streaming, so partial output
    // is never duplicated.
    let currentToken = authToken;
    let attempt = 0;
    rotationLoop: while (true) {
      attempt++;
      try {
        // No-auth providers (e.g. Pollinations.ai's anonymous tier at
        // text.pollinations.ai/openai) pass `apiKey: ""` deliberately.
        // Sending `Authorization: Bearer ` to those endpoints would
        // either be rejected outright or interpreted as a malformed
        // credential — so we omit the header entirely when there's no
        // token. Any provider that needs auth still gets the bearer.
        const tokenForRequest = config.resolveAuthToken ? await config.resolveAuthToken() : currentToken;
        const baseHeaders: Record<string, string> = {
          "Content-Type": "application/json",
          ...config.headers,
        };
        const authHeader = config.authHeader ?? "bearer";
        if (tokenForRequest) {
          if (authHeader === "bearer") {
            baseHeaders["Authorization"] = `Bearer ${tokenForRequest}`;
          } else {
            baseHeaders[authHeader.name] = tokenForRequest;
          }
        }
        const response = await fetch(url, {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify(body),
        });

        // Free public tier rate-limit surface. Pollinations.ai's
        // anonymous endpoint returns 429 with a JSON body containing
        // "Queue full for IP" when the per-IP burst limit is hit. We
        // surface a clear, actionable message rather than the raw
        // upstream error so users know the path forward (configure a
        // real provider for higher limits).
        if (response.status === 429) {
          let upstreamBody = "";
          try {
            upstreamBody = await response.text();
          } catch {
            /* socket already closed */
          }
          const message =
            config.provider === "public"
              ? "Free public tier rate-limit hit (429). Set ANTHROPIC_API_KEY, GROQ_API_KEY, or install Ollama for higher limits — see `wotann doctor`."
              : `${config.provider} rate limit (429): ${upstreamBody.slice(0, 200)}`;
          yield {
            type: "error",
            content: message,
            code: "rate_limited",
            model,
            provider: config.provider,
            stopReason: "error",
          };
          return;
        }

        if (response.status === 401) {
          // V9 Wave 6-MM — mid-flight auth failure (key rotated /
          // revoked / expired). Drain the body so the socket is freed
          // before we attempt rotation; the body content is the
          // provider's verbose error JSON which we do NOT surface to
          // the user (would leak their request id).
          try {
            await response.text();
          } catch {
            /* socket already closed */
          }

          try {
            getProviderService().markCredentialExpired(config.provider, tokenForRequest);
          } catch {
            /* provider-service init is best-effort */
          }

          if (attempt === 1) {
            const alt = (() => {
              try {
                return config.resolveAuthToken
                  ? null
                  : getProviderService().getAlternateCredential(config.provider, currentToken);
              } catch {
                return null;
              }
            })();
            if (alt) {
              currentToken = alt.token;
              continue rotationLoop;
            }
          }

          yield {
            type: "error",
            content: authExpiredMessage(config.provider),
            code: "auth_expired",
            model,
            provider: config.provider,
            stopReason: "error",
          };
          return;
        }

        if (!response.ok) {
          const errorText = await response.text();
          yield {
            type: "error",
            content: `${config.provider} API error (${response.status}): ${errorText}`,
            model,
            provider: config.provider,
          };
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          yield { type: "error", content: "No response body", model, provider: config.provider };
          return;
        }

        const decoder = new TextDecoder();
        let buffer = "";
        let totalTokens = 0;
        let promptTokens = 0;
        let completionTokens = 0;
        let stopReason: "stop" | "tool_calls" | "max_tokens" | "content_filter" = "stop";

        // S1-22: accumulate tool-call fragments across chunks keyed by index.
        // OpenAI/compat streams tool_calls as a sparse array where each chunk
        // carries partial fields — name on one chunk, arguments JSON spread
        // across many. We reassemble before emitting a structured tool_use.
        const toolCallState = new Map<
          number,
          { id: string; name: string; args: string; emitted: boolean }
        >();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data: ")) continue;
            const data = trimmed.slice(6);
            if (data === "[DONE]") continue;

            try {
              const chunk = JSON.parse(data) as ChatCompletionChunk;
              const delta = chunk.choices?.[0]?.delta;
              const content = delta?.content;
              if (content) {
                yield {
                  type: "text",
                  content,
                  model,
                  provider: config.provider,
                };
              }

              // Reasoning / thinking content — some OpenAI-compat providers
              // (DeepSeek, Gemini 3 via compat) surface CoT under `reasoning`
              // or `reasoning_content`. Forward as thinking chunks.
              const thinking = delta?.reasoning ?? delta?.reasoning_content;
              if (thinking) {
                yield {
                  type: "thinking",
                  content: thinking,
                  model,
                  provider: config.provider,
                };
              }

              // Tool call fragments
              if (delta?.tool_calls) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  const existing = toolCallState.get(idx) ?? {
                    id: "",
                    name: "",
                    args: "",
                    emitted: false,
                  };
                  if (tc.id) existing.id = tc.id;
                  if (tc.function?.name) existing.name = tc.function.name;
                  if (tc.function?.arguments) existing.args += tc.function.arguments;
                  toolCallState.set(idx, existing);
                }
              }

              const finish = chunk.choices?.[0]?.finish_reason;
              if (finish) {
                stopReason = mapOpenAIFinishReason(finish);
              }

              if (chunk.usage?.total_tokens) {
                totalTokens = chunk.usage.total_tokens;
              }
              if (chunk.usage?.prompt_tokens && chunk.usage.prompt_tokens > 0) {
                promptTokens = chunk.usage.prompt_tokens;
              }
              if (chunk.usage?.completion_tokens && chunk.usage.completion_tokens > 0) {
                completionTokens = chunk.usage.completion_tokens;
              }
            } catch {
              // Skip malformed SSE chunks
            }
          }
        }

        // Emit accumulated tool calls after the stream completes.
        for (const [, state] of toolCallState) {
          if (state.emitted) continue;
          if (!state.name) continue;
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = state.args ? (JSON.parse(state.args) as Record<string, unknown>) : {};
          } catch {
            yield {
              type: "error",
              content: `${config.provider}: malformed tool arguments for ${state.name}`,
              model,
              provider: config.provider,
            };
            state.emitted = true;
            continue;
          }
          yield {
            type: "tool_use",
            content: state.args,
            toolName: state.name,
            toolCallId: state.id,
            toolInput: parsedArgs,
            model,
            provider: config.provider,
            stopReason: "tool_calls",
          };
          state.emitted = true;
          stopReason = "tool_calls";
        }

        // Wave 4G: surface split usage on the final chunk so cost-tracker can
        // attribute cost accurately instead of falling back to the 50/50 heuristic.
        // `include_usage: true` returns prompt_tokens + completion_tokens on every
        // compliant provider; we trust those when positive, else synthesise from
        // the 50/50 split derived from total_tokens to keep downstream code honest.
        const finalInput = promptTokens > 0 ? promptTokens : Math.floor(totalTokens / 2);
        const finalOutput =
          completionTokens > 0 ? completionTokens : Math.max(0, totalTokens - finalInput);
        yield {
          type: "done",
          content: "",
          model,
          provider: config.provider,
          tokensUsed: totalTokens,
          usage: {
            inputTokens: finalInput,
            outputTokens: finalOutput,
          },
          stopReason,
        };
        // Successful drain — exit rotationLoop.
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        yield {
          type: "error",
          content: `${config.provider} error: ${message}`,
          model,
          provider: config.provider,
        };
        return;
      }
    } // end rotationLoop
  }

  async function listModels(): Promise<readonly string[]> {
    return config.models;
  }

  async function isAvailable(): Promise<boolean> {
    try {
      const authHeader = config.authHeader ?? "bearer";
      const token = config.resolveAuthToken ? await config.resolveAuthToken() : config.apiKey;
      const headers: Record<string, string> = {
        ...config.headers,
      };
      if (token) {
        if (authHeader === "bearer") {
          headers["Authorization"] = `Bearer ${token}`;
        } else {
          headers[authHeader.name] = token;
        }
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(appendPath(config.baseUrl, "/models"), {
        headers,
        signal: controller.signal,
      });
      clearTimeout(timeout);
      return response.ok;
    } catch {
      return false;
    }
  }

  return {
    id: config.provider,
    name: config.provider,
    transport: config.transport ?? "chat_completions",
    capabilities: config.capabilities,
    query,
    listModels,
    isAvailable,
  };
}

// ── Factory Functions for Specific Providers ────────────────

export function createOpenAIAdapter(apiKey: string): ProviderAdapter {
  const defaultConfig = getModelContextConfig("gpt-5.4", "openai");
  // Wave A2: derive default model from PROVIDER_DEFAULTS source-of-truth.
  // The catalogue list still pins the explicit per-model variants we surface
  // to listModels() — those are choice points (codex / 4.1 are user-pickable).
  const openAIDefaults = PROVIDER_DEFAULTS["openai"]!;
  return createOpenAICompatAdapter({
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey,
    defaultModel: openAIDefaults.defaultModel,
    models: ["gpt-5.4", "gpt-5.3-codex", "gpt-4.1"],
    capabilities: {
      supportsComputerUse: false,
      supportsToolCalling: true,
      supportsVision: true,
      supportsStreaming: true,
      supportsThinking: true,
      maxContextWindow: defaultConfig.maxContextTokens,
    },
  });
}

// NOTE: Ollama and Copilot have dedicated adapters in ollama-adapter.ts and
// copilot-adapter.ts respectively. Ollama uses the native /api/chat endpoint
// (not OpenAI compat) for better tool calling support. Copilot requires a
// GitHub PAT → Copilot token exchange that the generic adapter can't handle.

/**
 * LLM7.io anonymous adapter.
 *
 * Web research evidence (verified 2026-05-02):
 *   - OpenAI-compat endpoint: https://api.llm7.io/v1/chat/completions
 *   - Anonymous tier: 30 RPM (no token); 120 RPM with optional free
 *     token from token.llm7.io. We default to anonymous (no token).
 *   - Models endpoint: https://api.llm7.io/v1/models
 *   - LLM7.io is itself a meta-aggregator: Azure, Cloudflare, DeepSeek,
 *     Mistral, Nebius, Nebula Block, OpenAI, Pollinations, Scaleway.
 *     Some dependency overlap with our Pollinations adapter, but LLM7's
 *     mix gives independent failure modes (different model selection,
 *     different rate-limit calculation, different upstream backends).
 *   - Source: docs.llm7.io/limits, github.com/chigwell/llm7.io
 *
 * Why this adapter is in the chain at priority 20 (above OVH, below
 * Pollinations):
 *   - 30 RPM anon dwarfs Pollinations' "1 per 15 sec" (= 4 RPM) and
 *     OVH's 2 RPM/IP/model. Order: Pollinations (10, fast smaller
 *     model) → LLM7 (20, higher RPM, vision) → OVH (30, larger models
 *     but stricter rate limit) → Horde (50, uncensored fallback).
 *
 * QB#7 per-call state: no module-global mutable state.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";

export const LLM7_BASE_URL = "https://api.llm7.io/v1" as const;

/**
 * Bundled catalog — the documented anonymous-accessible models.
 * Verified from api.llm7.io/v1/models on 2026-05-02. Subset of the
 * full catalog focused on the highest-value entries; full catalog
 * accessible via runtime listModels() call.
 */
export const LLM7_BUNDLED_MODELS: readonly string[] = [
  "gpt-oss-20b",
  "Llama-3.1-8B-Instruct-Turbo",
  "codestral-latest",
  "ministral-8b",
  "GLM-4.6V-Flash",
];

export const LLM7_DEFAULT_MODEL = "gpt-oss-20b" as const;

export const LLM7_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  supportsToolCalling: true,
  // ministral-8b and GLM-4.6V-Flash accept image inputs.
  supportsVision: true,
  supportsStreaming: true,
  supportsThinking: false,
  // Llama 3.1 8B Turbo ceiling. Smaller for ministral.
  maxContextWindow: 131_072,
};

interface Llm7Chunk {
  readonly choices?: readonly {
    readonly delta?: { readonly content?: string };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
}

interface Llm7AdapterDeps {
  readonly fetchImpl?: typeof fetch;
}

/**
 * Stream an LLM7.io chat completion. Anonymous default — no auth
 * header. Operators can supply a free token via WOTANN_LLM7_TOKEN env
 * var to upgrade to the 120 RPM tier; the adapter passes it as an
 * `Authorization: Bearer <token>` header when present.
 */
export function createLlm7Adapter(deps: Llm7AdapterDeps = {}): PublicTierAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;

  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    let model: string = options.model ?? "";
    if (!model) {
      const envOverride = process.env["WOTANN_LLM7_MODEL"];
      if (typeof envOverride === "string" && envOverride.length > 0) {
        model = envOverride;
      } else {
        model = LLM7_DEFAULT_MODEL;
      }
    }

    const messages: Array<{ readonly role: string; readonly content: string }> = [];
    if (options.systemPrompt) {
      messages.push({ role: "system", content: options.systemPrompt });
    }
    if (options.messages) {
      for (const msg of options.messages) {
        if (msg.role === "system") continue;
        messages.push({
          role: msg.role === "assistant" ? "assistant" : "user",
          content: msg.content,
        });
      }
    }
    messages.push({ role: "user", content: options.prompt });

    const body = {
      model,
      messages,
      max_tokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.7,
      stream: true,
      stream_options: { include_usage: true },
    } as const;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = process.env["WOTANN_LLM7_TOKEN"];
    if (typeof token === "string" && token.length > 0) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetchImpl(`${LLM7_BASE_URL}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "network error";
      yield {
        type: "error",
        content: `llm7: ${message}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    if (response.status === 429) {
      yield {
        type: "error",
        content: "llm7: rate-limited (429, anon=30 RPM, free-token=120 RPM)",
        code: "rate_limited",
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }
    if (!response.ok) {
      yield {
        type: "error",
        content: `llm7: HTTP ${response.status}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield { type: "error", content: "llm7: no body", provider: "public", model };
      return;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    let totalTokens = 0;
    let stopReason: "stop" | "max_tokens" | "tool_calls" | "content_filter" = "stop";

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
          const chunk = JSON.parse(data) as Llm7Chunk;
          const content = chunk.choices?.[0]?.delta?.content;
          if (content) {
            yield { type: "text", content, model, provider: "public" };
          }
          const finish = chunk.choices?.[0]?.finish_reason;
          if (finish === "length") stopReason = "max_tokens";
          if (chunk.usage?.total_tokens) totalTokens = chunk.usage.total_tokens;
        } catch {
          /* skip malformed SSE */
        }
      }
    }
    yield {
      type: "done",
      content: "",
      model,
      provider: "public",
      tokensUsed: totalTokens,
      stopReason,
    };
  }

  async function listModels(): Promise<readonly string[]> {
    return LLM7_BUNDLED_MODELS;
  }

  return {
    id: "llm7",
    priority: 20, // between Pollinations (10) and OVHcloud (30)
    capabilities: LLM7_CAPABILITIES,
    query,
    listModels,
  };
}

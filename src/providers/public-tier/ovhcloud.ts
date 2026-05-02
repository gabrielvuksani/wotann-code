/**
 * OVHcloud AI Endpoints anonymous adapter.
 *
 * Web research evidence (verified 2026-05-02):
 *   - OpenAI-compat endpoint:
 *     https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions
 *   - Anonymous tier: 2 RPM / IP / model (no API key, no signup).
 *     Source: OVHcloud KB0065403 — "AI Endpoints Getting Started".
 *   - Catalog (2026-05-02):
 *     - Meta-Llama-3.3-70B-Instruct  (chat)
 *     - gpt-oss-120b                  (reasoning, 120B params)
 *     - gpt-oss-20b                   (reasoning, 20B)
 *     - Qwen3-32B                     (reasoning + tools, 32B)
 *     - Qwen3-Coder-30B-A3B-Instruct  (code, 256K context, 30B)
 *     - Mistral-Small-3.2-24B-Instruct-2506  (vision, 24B)
 *     - Qwen2.5-VL-72B-Instruct       (vision, 72B)
 *     - Mistral-7B-Instruct-v0.3      (chat)
 *
 * Why this adapter is in the chain: OVH is the FIRST anonymous tier in
 * WOTANN that ships VISION support (Qwen2.5-VL-72B + Mistral-Small 3.2).
 * It also ships the largest anonymous reasoning (gpt-oss-120b) and
 * largest anonymous chat (Llama 3.3 70B). EU-hosted (sovereignty +
 * GDPR posture for European users — quiet differentiator).
 *
 * Trade-off: 2 RPM per IP per model is restrictive — we slot OVH at
 * priority 30, between LLM7 (priority 20, 30 RPM anon) and AI Horde
 * (priority 50, slow but uncensored).
 *
 * Honest 429 handling: rate-limit errors are surfaced as an `error`
 * chunk with `code:"rate_limited"` so the fallback chain can fall
 * through.
 *
 * QB#7 per-call state: no module-global mutable state. The catalog is
 * a static constant.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";

export const OVHCLOUD_BASE_URL = "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1" as const;

/**
 * Bundled catalog — the documented anonymous-tier models. Verified from
 * the OVHcloud AI Endpoints catalog page on 2026-05-02. Keep this list
 * stable so tests and telemetry can observe drift.
 */
export const OVHCLOUD_BUNDLED_MODELS: readonly string[] = [
  "Meta-Llama-3.3-70B-Instruct",
  "gpt-oss-120b",
  "gpt-oss-20b",
  "Qwen3-32B",
  "Qwen3-Coder-30B-A3B-Instruct",
  "Mistral-Small-3.2-24B-Instruct-2506",
  "Qwen2.5-VL-72B-Instruct",
  "Mistral-7B-Instruct-v0.3",
];

export const OVHCLOUD_DEFAULT_MODEL = "Meta-Llama-3.3-70B-Instruct" as const;

export const OVHCLOUD_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  // Qwen3 / GPT-OSS / Mistral all support OpenAI-style tool calling.
  supportsToolCalling: true,
  // Qwen2.5-VL-72B and Mistral-Small-3.2-24B accept image inputs —
  // first vision in WOTANN's free tier.
  supportsVision: true,
  supportsStreaming: true,
  // GPT-OSS / Qwen3 reasoning streams — but the OpenAI-compat shim
  // does not expose explicit thinking tokens, so we leave this false
  // until the upstream documents a "thinking" content type.
  supportsThinking: false,
  // Qwen3-Coder ceiling. Other models are smaller — caller is expected
  // to clamp via tokenizer-aware logic.
  maxContextWindow: 256_000,
};

interface OvhCloudChunk {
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

interface OvhCloudAdapterDeps {
  readonly fetchImpl?: typeof fetch;
}

/**
 * Stream an OVHcloud chat completion. Anonymous tier — no Authorization
 * header. Rate limit (2 RPM/IP/model) surfaces as 429 → "rate_limited"
 * for fallback-chain consumption.
 */
export function createOvhCloudAdapter(deps: OvhCloudAdapterDeps = {}): PublicTierAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;

  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    let model: string = options.model ?? "";
    if (!model) {
      const envOverride = process.env["WOTANN_OVHCLOUD_MODEL"];
      if (typeof envOverride === "string" && envOverride.length > 0) {
        model = envOverride;
      } else {
        model = OVHCLOUD_DEFAULT_MODEL;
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

    let response: Response;
    try {
      response = await fetchImpl(`${OVHCLOUD_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "network error";
      yield {
        type: "error",
        content: `ovhcloud: ${message}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    if (response.status === 429) {
      yield {
        type: "error",
        content: "ovhcloud: anonymous tier rate-limited (429, 2 RPM/IP/model)",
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
        content: `ovhcloud: HTTP ${response.status}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield { type: "error", content: "ovhcloud: no body", provider: "public", model };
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
          const chunk = JSON.parse(data) as OvhCloudChunk;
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
    return OVHCLOUD_BUNDLED_MODELS;
  }

  return {
    id: "ovhcloud",
    priority: 30, // between LLM7 (20) and Horde (50)
    capabilities: OVHCLOUD_CAPABILITIES,
    query,
    listModels,
  };
}

/**
 * AI Horde anonymous adapter.
 *
 * Web research evidence (verified 2026-05-01):
 *   - Anonymous API key `0000000000` (10 zeros) is documented in the
 *     official README and at https://stablehorde.net/ — anonymous users
 *     get the LOWEST priority but the service is genuinely free.
 *     Source: https://github.com/Haidra-Org/AI-Horde/blob/main/README.md
 *   - OpenAI-compatible microservice: https://oai.aihorde.net/
 *     Confirms anonymous key works. Caveat: "context window and max
 *     tokens are capped to the maximum available workers serving that
 *     particular model" — so this is genuinely slow + capacity-limited
 *     compared to Pollinations.
 *   - Endpoint shape: standard OpenAI /v1/chat/completions JSON body.
 *
 * SLOW + LOW-PRIORITY by design. We mark this with a long-poll-tolerant
 * timeout (60s) and rank it BELOW Pollinations in the fallback chain.
 *
 * Honest 429 handling and 5xx surface as `rate_limited`-coded errors so
 * the chain falls through to the next adapter.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";

export const HORDE_BASE_URL = "https://oai.aihorde.net/v1" as const;
export const HORDE_ANONYMOUS_KEY = "0000000000" as const;
const HORDE_TIMEOUT_MS = 60_000; // long-poll tolerant — horde queue is slow

/**
 * Models known to be served by AI Horde workers as of 2026-05-01.
 * The /v1/models endpoint requires a specific Accept format and changes
 * frequently as workers come/go; we ship a small static list of the
 * most-frequently-served open models so first-run works without a live
 * model fetch. Users override per-call via --model.
 */
export const HORDE_BUNDLED_MODELS: readonly string[] = [
  "koboldcpp/L3-8B-Stheno-v3.2",
  "koboldcpp/Llama-3.1-8B-Instruct",
  "koboldcpp/MythoMax-L2-13b",
];

export const HORDE_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  // AI Horde's OpenAI-compat shim explicitly drops tools/functions:
  // "you cannot pass as many specialized parameters" per oai.aihorde.net
  // documentation. Conservative: report no tool calling.
  supportsToolCalling: false,
  supportsVision: false,
  supportsStreaming: true,
  supportsThinking: false,
  // Capped to the largest worker context — most workers run 4k-8k.
  // Document the floor so the model-router doesn't promise more.
  maxContextWindow: 8_192,
};

interface HordeChunk {
  readonly choices?: readonly {
    readonly delta?: { readonly content?: string };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly total_tokens?: number;
  };
}

interface HordeAdapterDeps {
  readonly fetchImpl?: typeof fetch;
  /** Override the anonymous key for tests. Production code never sets this. */
  readonly apiKey?: string;
}

export function createHordeAdapter(deps: HordeAdapterDeps = {}): PublicTierAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const apiKey = deps.apiKey ?? HORDE_ANONYMOUS_KEY;

  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    const model = options.model ?? HORDE_BUNDLED_MODELS[0]!;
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
      max_tokens: options.maxTokens ?? 1024, // horde workers are small
      temperature: options.temperature ?? 0.7,
      stream: true,
    } as const;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HORDE_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetchImpl(`${HORDE_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Horde uses standard Bearer auth with the anonymous key; some
          // workers also accept the legacy `apikey` header — we send
          // both for maximum compatibility (it's the same anonymous
          // string in either case so leakage is N/A).
          Authorization: `Bearer ${apiKey}`,
          apikey: apiKey,
          // Horde recommends a Client-Agent header so workers can
          // throttle abusive integrations. Honest declaration of who
          // we are.
          "Client-Agent": "wotann:public-tier:horde",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeout);
      const message = error instanceof Error ? error.message : "network error";
      // AbortError surfaces as a timeout — categorise as rate_limited so
      // the chain falls through (same UX as 429).
      const isTimeout = error instanceof Error && error.name === "AbortError";
      yield {
        type: "error",
        content: `horde: ${isTimeout ? "anonymous queue timeout" : message}`,
        code: isTimeout ? "rate_limited" : undefined,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }
    clearTimeout(timeout);

    if (response.status === 429 || response.status === 503) {
      yield {
        type: "error",
        content: `horde: anonymous queue full (HTTP ${response.status})`,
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
        content: `horde: HTTP ${response.status}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield { type: "error", content: "horde: no body", provider: "public", model };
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
          const chunk = JSON.parse(data) as HordeChunk;
          const content = chunk.choices?.[0]?.delta?.content;
          if (content) {
            yield { type: "text", content, model, provider: "public" };
          }
          if (chunk.choices?.[0]?.finish_reason === "length") {
            stopReason = "max_tokens";
          }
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
    // Static list — see HORDE_BUNDLED_MODELS comment above. Live fetch
    // would require parsing /api/v2/status/models which is a different
    // endpoint shape from /v1/models. Pragmatic: fewer moving parts.
    return HORDE_BUNDLED_MODELS;
  }

  return {
    id: "horde",
    // Lower priority than Pollinations: horde is slower, smaller context,
    // no tool calling. Used as the second-tier fallback.
    priority: 50,
    capabilities: HORDE_CAPABILITIES,
    query,
    listModels,
  };
}

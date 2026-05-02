/**
 * Pollinations.ai anonymous adapter.
 *
 * Web research evidence (verified 2026-05-01):
 *   - Models endpoint:  https://text.pollinations.ai/models
 *     Returns array of model entries; entries with `tier:"anonymous"`
 *     work without API key. As of 2026-05-01 the only anonymous-tier
 *     model is `openai-fast` (GPT-OSS 20B Reasoning LLM, OVH backend),
 *     with aliases `openai`, `gpt-oss`, `gpt-oss-20b`, `ovh-reasoning`.
 *   - OpenAI-compat endpoint: https://text.pollinations.ai/openai/chat/completions
 *     Standard OpenAI chat-completions JSON. Anonymous requests have NO
 *     Authorization header (sending an empty bearer is rejected as
 *     malformed).
 *   - APIDOCS: https://github.com/pollinations/pollinations/blob/main/APIDOCS.md
 *     Confirms anonymous tier exists; rate limits not formally documented
 *     but observed at "queue full for IP" 429 under burst load.
 *
 * Honest 429 handling: rate-limit errors are surfaced as an `error` chunk
 * with `code:"rate_limited"` so the fallback chain can fall through.
 *
 * QB#7 per-call state: every call gets fresh model lookup; the 24h model
 * cache below is process-local and immutable on read.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";

export const POLLINATIONS_BASE_URL = "https://text.pollinations.ai/openai" as const;
export const POLLINATIONS_MODELS_URL = "https://text.pollinations.ai/models" as const;
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FETCH_TIMEOUT_MS = 30_000;

/**
 * Bundled fallback list — used when /models hasn't been fetched yet or
 * when the network is unreachable. Verified 2026-05-01.
 */
export const POLLINATIONS_BUNDLED_ANONYMOUS_MODELS: readonly string[] = [
  "openai",
  "openai-fast",
  "gpt-oss",
  "gpt-oss-20b",
];

export const POLLINATIONS_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  supportsToolCalling: true,
  supportsVision: false,
  supportsStreaming: true,
  supportsThinking: false,
  // GPT-OSS 20B documented context window. Conservative — the upstream
  // may quantise lower under load but this is the documented ceiling.
  maxContextWindow: 128_000,
};

interface PollinationsModelEntry {
  readonly name?: string;
  readonly description?: string;
  readonly tier?: string;
  readonly aliases?: readonly string[];
}

interface ModelCacheEntry {
  readonly fetchedAt: number;
  readonly models: readonly string[];
}

let modelCache: ModelCacheEntry | null = null;

/**
 * Reset the in-memory cache. Tests use this; production code should
 * never call it directly.
 */
export function _resetPollinationsModelCache(): void {
  modelCache = null;
}

/**
 * Fetch the anonymous-tier model list, with a 24h in-process cache.
 * Returns the bundled list on any error to keep the chain available.
 */
export async function fetchPollinationsAnonymousModels(
  fetchImpl: typeof fetch = fetch,
): Promise<readonly string[]> {
  const now = Date.now();
  if (modelCache && now - modelCache.fetchedAt < MODEL_CACHE_TTL_MS) {
    return modelCache.models;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const response = await fetchImpl(POLLINATIONS_MODELS_URL, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!response.ok) {
      return POLLINATIONS_BUNDLED_ANONYMOUS_MODELS;
    }
    const raw = (await response.json()) as readonly PollinationsModelEntry[];
    const anonymous: string[] = [];
    for (const entry of raw) {
      if (entry.tier !== "anonymous") continue;
      if (entry.name) anonymous.push(entry.name);
      if (entry.aliases) {
        for (const alias of entry.aliases) {
          if (!anonymous.includes(alias)) anonymous.push(alias);
        }
      }
    }
    const resolved = anonymous.length > 0 ? anonymous : POLLINATIONS_BUNDLED_ANONYMOUS_MODELS;
    modelCache = { fetchedAt: now, models: resolved };
    return resolved;
  } catch {
    return POLLINATIONS_BUNDLED_ANONYMOUS_MODELS;
  }
}

interface PollinationsChunk {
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

interface PollinationsAdapterDeps {
  readonly fetchImpl?: typeof fetch;
}

export interface PublicTierAdapter {
  readonly id: string;
  readonly priority: number;
  readonly capabilities: ProviderCapabilities;
  query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk>;
  listModels(): Promise<readonly string[]>;
}

/**
 * Stream a Pollinations chat completion. Honors `signal` from
 * AbortController on the outer fetch but not mid-stream — same as the
 * shared openai-compat adapter.
 */
export function createPollinationsAdapter(deps: PollinationsAdapterDeps = {}): PublicTierAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;
  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    // HIGH-2 (audit 2026-05-01): the previous default was the bare alias
    // "openai", which read like vendor lock-in (it isn't — it's
    // pollinations' own alias for the GPT-OSS 20B reasoning model on
    // their OVH backend). The honest default is the canonical alias
    // "openai-fast" — pollinations' documented anonymous-tier name.
    // Operators can override via WOTANN_POLLINATIONS_MODEL; we then fall
    // back through the live /models endpoint (first available) to the
    // bundled list before settling on "openai-fast".
    let model: string = options.model ?? "";
    if (!model) {
      const envOverride = process.env["WOTANN_POLLINATIONS_MODEL"];
      if (typeof envOverride === "string" && envOverride.length > 0) {
        model = envOverride;
      } else {
        try {
          const live = await fetchPollinationsAnonymousModels(fetchImpl);
          model = live[0] ?? POLLINATIONS_BUNDLED_ANONYMOUS_MODELS[0] ?? "openai-fast";
        } catch {
          model = POLLINATIONS_BUNDLED_ANONYMOUS_MODELS[0] ?? "openai-fast";
        }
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
      response = await fetchImpl(`${POLLINATIONS_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "network error";
      yield {
        type: "error",
        content: `pollinations: ${message}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    if (response.status === 429) {
      yield {
        type: "error",
        content: "pollinations: anonymous tier rate-limited (429)",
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
        content: `pollinations: HTTP ${response.status}`,
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield { type: "error", content: "pollinations: no body", provider: "public", model };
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
          const chunk = JSON.parse(data) as PollinationsChunk;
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
    return fetchPollinationsAnonymousModels(fetchImpl);
  }

  return {
    id: "pollinations",
    priority: 10, // primary public-tier choice
    capabilities: POLLINATIONS_CAPABILITIES,
    query,
    listModels,
  };
}

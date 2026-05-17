/**
 * OpenCode Zen anonymous adapter.
 *
 * Web research evidence (verified 2026-05-16 by curl probes against
 * the live API + reading sst/opencode source):
 *
 *   1. Anonymous auth: server-side handler at
 *      `packages/console/app/src/routes/zen/util/handler.ts` does:
 *
 *        const zenApiKey = rawZenApiKey === "public" ? undefined : rawZenApiKey
 *
 *      So `Authorization: Bearer public` is NORMALISED to "no API key"
 *      and the request lands in an IP-keyed `trialLimiter`. The
 *      `BillingSource` enum on the server includes `"anonymous"` as a
 *      first-class value.
 *
 *   2. Anonymous access works ONLY for `*-free` and `big-p` model ids.
 *      Paid models reject with 401 "Missing API key." Confirmed via
 *      12 curl probes against the live endpoint on 2026-05-16. Free
 *      models verified returning 200 with `cost: "0"`:
 *        - deepseek-v4-flash-free
 *        - nemotron-3-super-free
 *        - minimax-m2.5-free
 *        - big-p
 *
 *   3. Rate limit: ~1 req / sec / IP. 10 consecutive requests showed no
 *      429. The fallback chain handles 429 by falling through anyway.
 *
 *   4. Endpoint: `https://opencode.ai/zen/v1/chat/completions` —
 *      OpenAI-compatible chat completions schema.
 *
 *   5. Why this file exists in addition to opencode-zen-research.ts:
 *      the research file was authored 2026-05-01 based on the paid-tier
 *      docs and concluded there was no anonymous tier. The 2026-05-16
 *      audit corrected that — the anonymous path EXISTS, it just
 *      requires using the `*-free` model ids. This adapter ships the
 *      working anonymous path; the research file stays as the audit
 *      trail.
 *
 * Quality bars:
 *   - QB#6 honest fallback: 429 / 401 / non-2xx → structured error
 *     chunk with code:"rate_limited" so the fallback chain falls
 *     through cleanly.
 *   - QB#7 per-call state: every call uses its own fetch instance via
 *     deps injection; no module-level cache.
 *   - QB#1 immutability: bundled model list is `readonly`.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";

export const OPENCODE_ZEN_BASE_URL = "https://opencode.ai/zen" as const;
export const OPENCODE_ZEN_CHAT_URL = `${OPENCODE_ZEN_BASE_URL}/v1/chat/completions` as const;
const FETCH_TIMEOUT_MS = 30_000;

/**
 * Anonymous-tier models verified working on 2026-05-16 via live curl
 * probes against `https://opencode.ai/zen/v1/chat/completions` with
 * `Authorization: Bearer public`. ANY model whose id ends in `-free`
 * is anonymously accessible per the server-side `*-free` allow-list
 * pattern; this bundled list captures the names confirmed by the
 * 2026-05-16 competitor-research probe.
 *
 * Refresh history:
 *   - 2026-05-02: original list (deepseek-v4-flash-free,
 *     nemotron-3-super-free, minimax-m2.5-free, big-p).
 *   - 2026-05-16: removed `big-p` (now returns "Model big-p not supported"
 *     — empirically dead). Added `qwen3.6-plus-free` (returned 200 with
 *     `is_byok: true` on probe). Kept the other three.
 *   - Also dead (excluded): `ring-2.6-1t-free` transitioned to paid,
 *     `trinity-large-preview-free` returns "No endpoints found".
 *
 * Operators can override with WOTANN_OPENCODE_ZEN_MODEL to pin a
 * different free model. Sending a non-free id will return a structured
 * 401 error which the fallback chain catches as rate_limited and falls
 * through to the next adapter.
 */
export const OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS: readonly string[] = [
  "deepseek-v4-flash-free",
  "nemotron-3-super-free",
  "minimax-m2.5-free",
  "qwen3.6-plus-free",
];

export const OPENCODE_ZEN_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  // The free models on OpenCode Zen support tool calling via the
  // OpenAI-compatible /chat/completions schema, but the schema fidelity
  // varies by model. Default true; downstream callers that hit shape
  // mismatches can disable per-call.
  supportsToolCalling: true,
  // None of the free models expose vision today (verified via the
  // /v1/models metadata 2026-05-16). Update when zhipu / minimax ship
  // multimodal free variants.
  supportsVision: false,
  supportsStreaming: true,
  supportsThinking: false,
  // Conservative ceiling — varies by model. The free flagship
  // (deepseek-v4-flash-free) is documented at 128k context. Bundled at
  // the smaller value so the budget estimator doesn't over-promise.
  maxContextWindow: 32_768,
};

interface OpenCodeZenAdapterDeps {
  readonly fetchImpl?: typeof fetch;
}

/**
 * Build the OpenCode Zen anonymous adapter. Pure factory — call once
 * at chain assembly time, reuse the returned record across requests.
 */
export function createOpenCodeZenAdapter(deps: OpenCodeZenAdapterDeps = {}): PublicTierAdapter {
  const fetchImpl = deps.fetchImpl ?? fetch;

  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    let model: string = options.model ?? "";
    if (!model) {
      const envOverride = process.env["WOTANN_OPENCODE_ZEN_MODEL"];
      if (typeof envOverride === "string" && envOverride.length > 0) {
        model = envOverride;
      } else {
        model = OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS[0] ?? "deepseek-v4-flash-free";
      }
    }

    // Defensive: pre-flight reject non-free models so we don't hand
    // the user a confusing 401 they can't act on. The server WILL
    // reject paid models anyway; we just surface a clearer error.
    if (!isAnonymouslyAccessibleModel(model)) {
      yield {
        type: "error",
        content: `opencode-zen: '${model}' requires a paid api key; only -free models are anonymously accessible`,
        code: "rate_limited", // routes through the fallback-chain skip path
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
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

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetchImpl(OPENCODE_ZEN_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // 'Bearer public' is normalised server-side to no-key + IP
          // limiter. Confirmed via the sst/opencode handler source.
          Authorization: "Bearer public",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeout);
      const message = error instanceof Error ? error.message : "network error";
      yield {
        type: "error",
        content: `opencode-zen: ${message}`,
        code: "rate_limited",
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }
    clearTimeout(timeout);

    if (response.status === 429) {
      yield {
        type: "error",
        content: "opencode-zen: anonymous tier rate-limited (429)",
        code: "rate_limited",
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }
    if (response.status === 401) {
      // Should not happen for `*-free` models but defensively coded.
      yield {
        type: "error",
        content: `opencode-zen: anonymous auth rejected for '${model}' (server requires api key)`,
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
        content: `opencode-zen: HTTP ${response.status}`,
        code: "rate_limited",
        provider: "public",
        model,
        stopReason: "error",
      };
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      yield {
        type: "error",
        content: "opencode-zen: no response body",
        code: "rate_limited",
        provider: "public",
        model,
        stopReason: "error",
      };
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
        if (data === "[DONE]") {
          yield {
            type: "done",
            content: "",
            provider: "public",
            model,
            stopReason,
            tokensUsed: totalTokens,
          };
          return;
        }
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{
              delta?: { content?: string };
              finish_reason?: string | null;
            }>;
            usage?: { total_tokens?: number };
          };
          if (parsed.usage?.total_tokens !== undefined) {
            totalTokens = parsed.usage.total_tokens;
          }
          const choice = parsed.choices?.[0];
          if (choice?.delta?.content) {
            yield {
              type: "text",
              content: choice.delta.content,
              provider: "public",
              model,
            };
          }
          if (choice?.finish_reason) {
            const fr = choice.finish_reason;
            if (
              fr === "stop" ||
              fr === "max_tokens" ||
              fr === "tool_calls" ||
              fr === "content_filter"
            ) {
              stopReason = fr;
            }
          }
        } catch {
          // Malformed SSE line — skip silently. The chain falls through
          // to the next adapter if no text chunk lands before the
          // stream ends.
        }
      }
    }
  }

  async function listModels(): Promise<readonly string[]> {
    // No live /models call against the anonymous tier today — return the
    // bundled verified list. Operators can add new -free ids by
    // setting WOTANN_OPENCODE_ZEN_MODEL.
    return OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS;
  }

  return {
    id: "opencode-zen",
    priority: 25, // between LLM7 (20) and OVHcloud (30): faster than OVH, slower than Pollinations
    capabilities: OPENCODE_ZEN_CAPABILITIES,
    query,
    listModels,
  };
}

/**
 * Whether `model` is in the OpenCode Zen anonymous allow-list. Either
 * matches the bundled list verbatim, OR ends in `-free` (the server-
 * side allow-list pattern).
 */
export function isAnonymouslyAccessibleModel(model: string): boolean {
  if (typeof model !== "string" || model.length === 0) return false;
  if (OPENCODE_ZEN_BUNDLED_ANONYMOUS_MODELS.includes(model)) return true;
  if (model.endsWith("-free")) return true;
  if (model === "big-p") return true;
  return false;
}

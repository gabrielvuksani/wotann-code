/**
 * Core agent bridge: routes prompts through the provider fallback chain.
 *
 * FALLBACK ARCHITECTURE (never degrade the model):
 *   preferred provider → other authenticated providers → free tier
 *
 * When a provider is rate-limited, the bridge walks the entire fallback chain
 * until it finds one that works. Free models (Ollama + community APIs) are the
 * ultimate safety net — the user always gets a response.
 */

import type { ProviderName, WotannQueryOptions } from "./types.js";
import type { ProviderAdapter, StreamChunk, UnifiedQueryOptions } from "../providers/types.js";
import { ModelRouter } from "../providers/model-router.js";
import { RateLimitManager } from "../providers/rate-limiter.js";
import { buildFallbackChain } from "../providers/fallback-chain.js";
import { augmentQuery, parseToolCallsFromText } from "../providers/capability-augmenter.js";
import { AccountPool } from "../providers/account-pool.js";
import { SemanticCache, bigramEmbedding } from "../memory/semantic-cache.js";
import { estimatePromptTokens, estimateCost } from "../telemetry/token-estimator.js";

/**
 * SB-NEW-6 helper: does a given provider's adapter support the requested
 * model? Substring-match against the well-known model-family prefixes so we
 * don't have to hard-code every catalogue entry. Conservative: when in
 * doubt, return false so the adapter uses its own default rather than
 * pretending to support a foreign model.
 */
/**
 * Provider → model-name-prefix families. Used by `providerSupportsModel`
 * below to decide whether a foreign-provider model id can be served by
 * the named provider (e.g., does `openrouter` accept `anthropic/claude-
 * sonnet-4-7`? Yes, because `"anthropic/"` is in openrouter's family).
 *
 * Lifted to a module-level FROZEN const (was a per-call closure) so:
 *   - Tests can import the map directly and assert specific entries.
 *   - Other modules (cli-registry future, capability-equalizer) can
 *     consume the same source of truth without copy-paste.
 *
 * TECH-DEBT (vendor-agnostic audit 2026-05-16, CRIT): this map IS a
 * 2nd source of truth alongside `PROVIDER_DEFAULTS` — adding a new
 * provider means editing here AND model-defaults.ts. The right next
 * step is to fold `modelFamilies?: readonly string[]` into
 * `ProviderDefault` (src/providers/model-defaults.ts:43+) so each
 * provider owns its own prefix list. Defer-with-anchor: ~22 entries
 * to add to PROVIDER_DEFAULTS + this function then becomes a thin
 * `PROVIDER_DEFAULTS[provider]?.modelFamilies` lookup. ~50 LOC + 22
 * registry edits — separate session.
 *
 * Why each entry exists:
 *   - First-class provider adapters (anthropic, openai, codex, gemini,
 *     deepseek, xai, mistral, ollama): native model-name prefixes.
 *   - Cloud catalogues (together, fireworks, huggingface, openrouter):
 *     `<vendor>/<model>` slug-vendor segments.
 *   - Cloud aggregators (groq, sambanova, cerebras): re-host common
 *     model families behind their own auth — the vendor's prefix is
 *     what their API speaks.
 *   - Bedrock / Vertex: cloud-prefixed slugs (`amazon.titan`,
 *     `cohere.`, etc.) reflect AWS/GCP marketplace naming.
 *   - openrouter's "free" entry: matches the `:free` capacity suffix
 *     OpenRouter exposes on free-tier copies of models.
 */
export const MODEL_FAMILY_PREFIXES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  anthropic: ["claude-"],
  "anthropic-cli": ["claude-"],
  copilot: ["claude-", "gpt-"],
  openai: ["gpt-", "o1-", "o3-"],
  codex: ["codex"],
  gemini: ["gemini-"],
  vertex: ["gemini-"],
  deepseek: ["deepseek-"],
  xai: ["grok-"],
  mistral: ["mistral-", "codestral", "mixtral-"],
  ollama: ["llama-", "qwen", "gemma", "mistral-", "deepseek-", "nemotron", "hermes", "phi-"],
  together: ["meta-llama/", "mistralai/", "qwen/"],
  fireworks: ["accounts/fireworks/", "llama-"],
  huggingface: ["meta-llama/", "qwen/", "mistralai/"],
  groq: ["llama-", "mixtral-", "gemma-"],
  perplexity: ["sonar"],
  azure: ["gpt-", "o1-", "o3-"],
  bedrock: ["claude-", "llama-", "mistral.", "amazon.titan", "cohere."],
  sambanova: ["llama-", "deepseek-", "qwen"],
  cerebras: ["llama-", "qwen", "deepseek-"],
  // ProviderName "openrouter" (types.ts) is one of the 8 first-class
  // providers. Without an entry here, any cross-provider hop landing
  // on OpenRouter triggers the unknown-provider path and the user's
  // chosen model is silently stripped (replaced with `undefined`),
  // downgrading to the adapter's default. OpenRouter slugs are
  // <vendor>/<model>; the vendor segment is what we match. "free"
  // is the `:free` capacity-tier suffix.
  openrouter: [
    "meta-llama/",
    "anthropic/",
    "openai/",
    "google/",
    "deepseek/",
    "qwen/",
    "mistralai/",
    "x-ai/",
    "cohere/",
    "free",
  ],
});

function providerSupportsModel(provider: string, model: string | undefined): boolean {
  if (!model) return false;
  const lower = model.toLowerCase();
  const prefixes = MODEL_FAMILY_PREFIXES[provider];
  if (!prefixes) return false;
  return prefixes.some((p) => lower.startsWith(p) || lower.includes(p));
}

function textLooksLikeToolCall(text: string): boolean {
  return (
    /<tool_call\b/i.test(text) ||
    /<tool_use\b/i.test(text) ||
    /\[TOOL_CALLS\]/i.test(text) ||
    /<\|python_tag\|>/i.test(text) ||
    /<\|recipient\|>/i.test(text) ||
    /Action:\s*```/i.test(text) ||
    /<[｜|]tool[▁_]/i.test(text)
  );
}

function textMayBeToolCallPrefix(text: string): boolean {
  const tail = text.slice(-96);
  return (
    /<(?:t|to|too|tool|tool_|tool_c|tool_ca|tool_cal|tool_call)?$/i.test(tail) ||
    /<tool_(?:u|us|use)?$/i.test(tail) ||
    /\[(?:T|TO|TOO|TOOL|TOOL_|TOOL_C|TOOL_CA|TOOL_CAL|TOOL_CALL|TOOL_CALLS)?$/i.test(tail) ||
    /<\|python(?:_|_?t|_?ta|_?tag)?$/i.test(tail) ||
    /<\|recipient?$/i.test(tail)
  );
}

export interface AgentBridgeConfig {
  readonly adapters: ReadonlyMap<ProviderName, ProviderAdapter>;
  readonly router: ModelRouter;
  readonly rateLimiter: RateLimitManager;
  readonly accountPool?: AccountPool;
  readonly defaultModel?: string;
  readonly defaultProvider?: ProviderName;
  /**
   * Pre-flight cost/token estimator hook. Called once per query() before
   * the fallback chain walks. Use for budget display, cost audit, or
   * routing-aware decisions. Optional — wire only when a consumer wants
   * the signal (telemetry emitter, cost preview UI, etc.).
   */
  readonly onPreflightEstimate?: (e: {
    readonly provider: ProviderName;
    readonly model: string | undefined;
    readonly estimatedTokens: number;
    readonly estimatedCostUsd: number;
  }) => void;
}

export interface QueryResult {
  readonly content: string;
  readonly model: string;
  readonly provider: ProviderName;
  readonly tokensUsed: number;
  readonly durationMs: number;
  readonly usedFallback: boolean;
  readonly fallbackChain?: readonly string[];
}

export class AgentBridge {
  private readonly adapters: ReadonlyMap<ProviderName, ProviderAdapter>;
  private readonly router: ModelRouter;
  private readonly rateLimiter: RateLimitManager;
  private readonly accountPool: AccountPool | null;
  private readonly defaultModel: string;
  private readonly defaultProvider: ProviderName;
  private readonly onPreflightEstimate: AgentBridgeConfig["onPreflightEstimate"] | undefined;
  /**
   * Phase 13 Wave-3C — optional semantic LLM response cache. Gated via
   * WOTANN_SEMANTIC_CACHE=1. Uses a lightweight char-bigram surrogate
   * embedding so the cache stays self-contained (no ML dep). Per-session
   * (per-bridge-instance) state — never module-global.
   */
  private semanticCache: SemanticCache<QueryResult> | null = null;

  constructor(config: AgentBridgeConfig) {
    this.adapters = config.adapters;
    this.router = config.router;
    this.rateLimiter = config.rateLimiter;
    this.accountPool = config.accountPool ?? null;
    // Empty-string sentinels: when caller omits these, the router/discovery
    // path picks based on the actually-installed providers rather than
    // forcing an Ollama+gemma fallback the user may not have installed.
    this.defaultModel = config.defaultModel ?? "";
    this.defaultProvider = config.defaultProvider ?? ("" as ProviderName);
    this.onPreflightEstimate = config.onPreflightEstimate;
    if (process.env["WOTANN_SEMANTIC_CACHE"] === "1") {
      this.semanticCache = new SemanticCache<QueryResult>({
        similarityThreshold: 0.95,
        embed: async (text) => bigramEmbedding(text),
      });
    }
  }

  /**
   * Stream a query through the agent bridge with full fallback chain.
   *
   * On rate limit or error: walks through ALL authenticated providers,
   * then falls to free tier as ultimate safety net.
   */
  async *query(options: WotannQueryOptions): AsyncGenerator<StreamChunk> {
    const startTime = Date.now();

    // Route to best provider for this task
    const routing = this.router.route(this.router.classifyIntent(options.prompt));

    const preferredProvider = options.provider ?? routing.provider;
    const providerLocked =
      options.allowProviderFallback !== true &&
      options.provider !== undefined &&
      options.provider.trim().length > 0 &&
      options.provider !== "auto";
    // "auto" means let the adapter pick its default — don't pass it through.
    // If the caller explicitly selected a provider but did not select a
    // model, do not pair that provider with the router's model for another
    // provider. The adapter can then choose its own discovered/default model.
    const routedModel = routing.model === "auto" ? undefined : routing.model;
    const requestedModel = options.model && options.model !== "auto" ? options.model : undefined;
    const model =
      requestedModel ??
      (providerSupportsModel(preferredProvider, routedModel) ? routedModel : undefined);

    // Pre-flight token + cost estimate (telemetry). Zero pricing is honest
    // — callers wire real pricing via onPreflightEstimate when they know
    // the active provider's per-1k rate. Wrapped in try/catch so a bad
    // estimate never blocks a query.
    if (this.onPreflightEstimate) {
      try {
        const promptText =
          options.prompt + (options.systemPrompt ? `\n${options.systemPrompt}` : "");
        const estimatedTokens = estimatePromptTokens(promptText);
        const costEstimate = estimateCost({
          prompt: promptText,
          expectedOutputTokens: options.maxTokens ?? 1024,
          pricing: { inputPer1k: 0, outputPer1k: 0 },
        });
        this.onPreflightEstimate({
          provider: preferredProvider,
          model,
          estimatedTokens,
          estimatedCostUsd: costEstimate.totalCostUsd,
        });
      } catch {
        // non-fatal — estimate is best-effort telemetry
      }
    }

    // Build full fallback chain: preferred → other paid → free
    const fullChain = buildFallbackChain(preferredProvider, new Set(this.adapters.keys()), (p) =>
      this.rateLimiter.isRateLimited(p),
    );
    const chain = fullChain;

    const queryOptions: UnifiedQueryOptions = {
      prompt: options.prompt,
      systemPrompt: options.systemPrompt,
      messages: options.context,
      model,
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      stream: true,
      // S1-1: forward tools into the adapter layer. Without this, every
      // adapter sees `tools: undefined` and either strips tool calls from
      // the request body or emulates them via XML in the system prompt but
      // never parses the response — breaking the entire capability-
      // equalisation thesis for every non-Ollama provider.
      tools: options.tools?.map(
        (t) =>
          ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          }) as const,
      ),
      // Wave A3.1 — forward LLMFlow tag onto the adapter layer so any
      // future per-flow request shaping (e.g. cheaper model for
      // embed_query, max-thinking for critic_review) can read it
      // without re-plumbing. The cost-tracker reads it from the
      // runtime side; this passthrough keeps the adapter layer
      // observability-aware too.
      ...(options.flow !== undefined ? { flow: options.flow } : {}),
      // Round 63 turn-23 — vision/multimodal media. Adapters
      // (anthropic-adapter.ts:324, openai-compat-adapter.ts:214,
      // gemini-native-adapter.ts:289, ollama-adapter.ts:246) all
      // consume options.media; this thread-through unblocks vision
      // queries from the runtime's public query() API. Conditional
      // spread mirrors the `flow` pattern above so absent media
      // doesn't surface as a noisy `media: undefined` field on the
      // wire.
      ...(options.media !== undefined && options.media.length > 0 ? { media: options.media } : {}),
      // Reasoning-effort plumbing. Codex/gpt-5.5, anthropic extended
      // thinking, and openai gpt-5/o-series all accept a per-request
      // effort hint. Without this thread-through the runtime's
      // `/thinking` setting never reaches the wire format, and the
      // server defaults to `xhigh` (codex) or `medium` (openai) —
      // which makes "test, who are you?" take 75s. Each adapter
      // translates the agnostic enum into its native shape; non-
      // reasoning adapters silently ignore.
      ...(options.reasoningEffort !== undefined
        ? { reasoningEffort: options.reasoningEffort }
        : {}),
    };

    // Walk the fallback chain until one succeeds
    const triedProviders: ProviderName[] = [];
    let sawSelectedProviderChunk = false;
    let selectedProviderFailure: string | null = null;
    let selectedProviderRateLimited = false;

    for (const entry of chain) {
      if (providerLocked && entry.provider !== preferredProvider && !selectedProviderRateLimited) {
        continue;
      }

      if (entry.rateLimited) {
        if (providerLocked && entry.provider === preferredProvider) {
          selectedProviderRateLimited = true;
          selectedProviderFailure = `Selected provider "${entry.provider}" is currently rate-limited.`;
        }
        continue;
      }

      const adapter = this.adapters.get(entry.provider);
      if (!adapter) {
        if (providerLocked) {
          selectedProviderFailure = `Selected provider "${entry.provider}" is not configured in this runtime. Run /providers to inspect available providers.`;
        }
        continue;
      }

      triedProviders.push(entry.provider);

      const triedAccountIds = new Set<string>();
      const maxAccountAttempts = Math.max(
        1,
        this.accountPool?.getAccounts(entry.provider).length ?? 0,
      );

      for (let accountAttempt = 0; accountAttempt < maxAccountAttempts; accountAttempt++) {
        const account = this.accountPool?.getBestAccount(entry.provider) ?? null;
        if (account && triedAccountIds.has(account.id)) {
          break;
        }
        if (account) triedAccountIds.add(account.id);

        // SB-NEW-6 fix: only strip the model on cross-provider hops when the
        // requested model is provider-specific (e.g. claude-* on openai). When
        // the model is supported by the new provider — e.g. user requested
        // claude-sonnet-4-7 and we're hopping anthropic → copilot which proxies
        // Claude — preserve the user's explicit choice. Without this, every
        // fallback hop silently downgraded to the new provider's default model
        // even when the user's choice was actually available.
        const baseOptions: UnifiedQueryOptions =
          entry.provider === preferredProvider
            ? queryOptions
            : {
                ...queryOptions,
                model: providerSupportsModel(entry.provider, queryOptions.model)
                  ? queryOptions.model
                  : undefined,
              };

        // Apply capability augmentation — makes tool calling, vision, thinking work
        // across ALL providers via prompt injection for models that lack native support
        const adapterOptions = augmentQuery(
          account ? { ...baseOptions, authToken: account.token } : baseOptions,
          adapter.capabilities,
        );

        try {
          const attemptStart = Date.now();
          let gotContent = false;
          let lastErrorMessage: string | null = null;
          let hitRateLimit = false;
          let rateLimitProbe = "";

          // Some providers advertise native tool calling but still emit
          // tool-shaped XML/JSON as plain text when the model follows tool
          // examples from training data. Treat those markers as executable
          // tool calls whenever this query registered tools, regardless of
          // the adapter's native capability flag.
          const canParseTextTools = true;
          let textToolBuffer = "";
          let holdingTextTool = false;
          let textToolEmitted = false;

          for await (const chunk of adapter.query(adapterOptions)) {
            if (providerLocked) sawSelectedProviderChunk = true;

            if (chunk.type === "text") {
              rateLimitProbe = `${rateLimitProbe}${chunk.content}`.slice(0, 1_000);
              if (isRateLimitError(rateLimitProbe)) {
                lastErrorMessage = rateLimitProbe;
                hitRateLimit = true;
                if (account) this.accountPool?.recordRateLimit(account.id, 60_000);
                if (
                  remainingHealthyAccounts(entry.provider, triedAccountIds, this.accountPool) === 0
                ) {
                  this.rateLimiter.markRateLimited(entry.provider, 60_000);
                }
                if (providerLocked && entry.provider === preferredProvider) {
                  selectedProviderRateLimited = true;
                  selectedProviderFailure = rateLimitProbe;
                }
                gotContent = false;
                break;
              }
              gotContent = true;
            }

            if (chunk.type === "tool_use") {
              gotContent = true;
            }

            if (chunk.type === "error") {
              lastErrorMessage = chunk.content;
              if (providerLocked) selectedProviderFailure = chunk.content;
              if (
                isStructuredRateLimitCode(chunk.code) ||
                isRateLimitError(chunk.content) ||
                isProviderUnavailableError(chunk.content)
              ) {
                hitRateLimit = true;
                if (account) this.accountPool?.recordRateLimit(account.id, 60_000);
                if (
                  remainingHealthyAccounts(entry.provider, triedAccountIds, this.accountPool) === 0
                ) {
                  this.rateLimiter.markRateLimited(entry.provider, 60_000);
                }
                if (providerLocked && entry.provider === preferredProvider) {
                  selectedProviderRateLimited = true;
                  selectedProviderFailure = chunk.content;
                }
                gotContent = false;
                break;
              }
            }

            if (!canParseTextTools) {
              yield { ...chunk, provider: entry.provider };
            } else if (chunk.type === "text") {
              textToolBuffer += chunk.content;
              if (!textToolEmitted) {
                const calls = parseToolCallsFromText(textToolBuffer, adapterOptions.model);
                if (calls.length > 0) {
                  textToolEmitted = true;
                  holdingTextTool = false;
                  textToolBuffer = "";
                  for (const parsed of calls) {
                    yield {
                      type: "tool_use",
                      content: JSON.stringify(parsed.args),
                      toolName: parsed.name,
                      toolInput: parsed.args as Record<string, unknown>,
                      provider: entry.provider,
                      stopReason: "tool_calls",
                    };
                  }
                } else if (
                  holdingTextTool ||
                  textLooksLikeToolCall(textToolBuffer) ||
                  textMayBeToolCallPrefix(textToolBuffer)
                ) {
                  holdingTextTool = true;
                } else {
                  const content = textToolBuffer;
                  textToolBuffer = "";
                  yield { ...chunk, content, provider: entry.provider };
                }
              }
            } else if (chunk.type === "done") {
              if (!textToolEmitted && textToolBuffer) {
                const calls = parseToolCallsFromText(textToolBuffer, adapterOptions.model);
                if (calls.length > 0) {
                  textToolEmitted = true;
                  for (const parsed of calls) {
                    yield {
                      type: "tool_use",
                      content: JSON.stringify(parsed.args),
                      toolName: parsed.name,
                      toolInput: parsed.args as Record<string, unknown>,
                      provider: entry.provider,
                      stopReason: "tool_calls",
                    };
                  }
                } else {
                  yield {
                    type: "text",
                    content: textToolBuffer,
                    provider: entry.provider,
                    model: chunk.model,
                  };
                }
                textToolBuffer = "";
                holdingTextTool = false;
              }
              yield {
                ...chunk,
                provider: entry.provider,
                stopReason: chunk.stopReason ?? (textToolEmitted ? "tool_calls" : "stop"),
              };
            } else {
              yield { ...chunk, provider: entry.provider };
            }
          }

          if (gotContent) {
            // Success — record health and return
            if (account) {
              this.accountPool?.recordSuccess(account.id, Date.now() - attemptStart);
            }
            this.router.recordResult(entry.provider, true, Date.now() - startTime);
            return;
          }

          if (account && lastErrorMessage && isBillingError(lastErrorMessage)) {
            this.accountPool?.recordBillingFailure(account.id);
          }

          if (hitRateLimit) {
            // Try the next account for the same provider before cascading away.
            continue;
          }

          if (providerLocked && !selectedProviderRateLimited && lastErrorMessage) {
            this.router.recordResult(entry.provider, false, Date.now() - startTime);
            return;
          }

          if (providerLocked && !selectedProviderRateLimited && !gotContent && !hitRateLimit) {
            selectedProviderFailure =
              selectedProviderFailure ??
              `Selected provider "${entry.provider}" returned no content. Use /provider to switch explicitly, or retry this provider.`;
            yield {
              type: "error",
              content: selectedProviderFailure,
              provider: entry.provider,
              model,
              stopReason: "error",
            };
            return;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unknown error";
          this.router.recordResult(entry.provider, false, Date.now() - startTime);

          if (isRateLimitError(message) || isProviderUnavailableError(message)) {
            if (account) this.accountPool?.recordRateLimit(account.id, 60_000);
            if (remainingHealthyAccounts(entry.provider, triedAccountIds, this.accountPool) === 0) {
              this.rateLimiter.markRateLimited(entry.provider, 60_000);
            }
            if (providerLocked && entry.provider === preferredProvider) {
              selectedProviderRateLimited = true;
              selectedProviderFailure = message;
            }
            continue;
          }

          if (account && isBillingError(message)) {
            this.accountPool?.recordBillingFailure(account.id);
          }

          if (providerLocked && !selectedProviderRateLimited) {
            selectedProviderFailure = message;
          }

          // Non-rate-limit error — stop trying this provider and fall through.
          break;
        }
      }
    }

    if (providerLocked && !selectedProviderRateLimited) {
      if (!sawSelectedProviderChunk) {
        yield {
          type: "error",
          content:
            selectedProviderFailure ??
            `Selected provider "${preferredProvider}" did not produce a response. Use /providers to inspect availability or switch with /provider <name>.`,
          provider: preferredProvider,
          model,
          stopReason: "error",
        };
      }
      return;
    }

    yield {
      type: "error",
      content: `All providers exhausted (tried: ${triedProviders.join(" → ")}). Configure additional providers with \`wotann providers\` or install Ollama for local free models.`,
      provider: preferredProvider,
    };
  }

  /**
   * Non-streaming query — collects all chunks into a single result.
   */
  async querySync(options: WotannQueryOptions): Promise<QueryResult> {
    // Phase 13 Wave-3C: semantic cache hit check before running the full
    // streaming pipeline. Cache key is the prompt+system+model combo so
    // different system prompts and models don't collide. Honest:
    // cache.get failure falls through to the full query path.
    if (this.semanticCache) {
      try {
        const cacheKey = `${options.systemPrompt ?? ""}::${options.model ?? ""}::${options.prompt}`;
        const hit = await this.semanticCache.get(cacheKey);
        if (hit !== null) return hit;
      } catch {
        /* honest fall-through: miss treated as cache unavailable */
      }
    }

    const startTime = Date.now();
    let content = "";
    let model = this.defaultModel;
    let provider = this.defaultProvider;
    let tokensUsed = 0;
    let usedFallback = false;
    const fallbackChain: string[] = [];

    for await (const chunk of this.query(options)) {
      if (chunk.type === "text") {
        content += chunk.content;
      }
      if (chunk.model) model = chunk.model;
      if (chunk.provider) {
        if (provider !== chunk.provider && fallbackChain.length > 0) {
          usedFallback = true;
        }
        provider = chunk.provider;
        if (!fallbackChain.includes(chunk.provider)) {
          fallbackChain.push(chunk.provider);
        }
      }
      if (chunk.tokensUsed) tokensUsed = chunk.tokensUsed;
    }

    const result: QueryResult = {
      content,
      model,
      provider,
      tokensUsed,
      durationMs: Date.now() - startTime,
      usedFallback,
      fallbackChain,
    };
    // Phase 13 Wave-3C: populate semantic cache on success. Skip on
    // empty content (errors upstream should not pollute the cache).
    if (this.semanticCache && content.length > 0) {
      try {
        const cacheKey = `${options.systemPrompt ?? ""}::${options.model ?? ""}::${options.prompt}`;
        await this.semanticCache.set(cacheKey, result);
      } catch {
        /* honest fall-through: cache.set failure is non-fatal */
      }
    }
    return result;
  }

  getAvailableProviders(): readonly ProviderName[] {
    return [...this.adapters.keys()];
  }

  /**
   * Return the adapter for a given provider name, if registered.
   * Exposed so callers (e.g. runtime tool-schema assembly) can read
   * capability flags without poking at the private adapter map.
   */
  getAdapter(provider: ProviderName): ProviderAdapter | null {
    return this.adapters.get(provider) ?? null;
  }
}

function isRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("rate limit") ||
    lower.includes("rate-limit") ||
    lower.includes("429") ||
    lower.includes("529") ||
    lower.includes("overloaded") ||
    lower.includes("resource_exhausted") ||
    lower.includes("too many requests") ||
    lower.includes("quota exceeded") ||
    lower.includes("quota_exceeded") ||
    lower.includes("usage limit") ||
    lower.includes("hit your limit") ||
    lower.includes("reached your limit") ||
    lower.includes("limit resets") ||
    lower.includes("limit reached")
  );
}

function isStructuredRateLimitCode(code: StreamChunk["code"] | undefined): boolean {
  return code === "rate_limited" || code === "quota_exceeded";
}

function isProviderUnavailableError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("aborted") ||
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("fetch failed") ||
    lower.includes("network error") ||
    lower.includes("no response body")
  );
}

function isBillingError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("billing") ||
    lower.includes("insufficient funds") ||
    lower.includes("payment") ||
    lower.includes("credit balance") ||
    lower.includes("subscription required")
  );
}

function remainingHealthyAccounts(
  provider: ProviderName,
  triedAccountIds: ReadonlySet<string>,
  accountPool: AccountPool | null,
): number {
  if (!accountPool) return 0;
  return accountPool.getAccounts(provider).filter((account) => !triedAccountIds.has(account.id))
    .length;
}

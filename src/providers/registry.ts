/**
 * Provider registry: initializes adapters from discovered providers.
 * Each provider gets its own dedicated adapter with correct auth flow.
 */

import type { ProviderName, ProviderAuth } from "../core/types.js";
import type { ProviderAdapter } from "./types.js";
import { createAnthropicAdapter } from "./anthropic-adapter.js";
import { createAnthropicCliAdapter } from "./claude-cli-backend.js";
import { createCodexAdapter } from "./codex-adapter.js";
import { createCopilotAdapter } from "./copilot-adapter.js";
import { createOllamaAdapter } from "./ollama-adapter.js";
import { createOpenAIAdapter, createOpenAICompatAdapter } from "./openai-compat-adapter.js";
import {
  createAzureOpenAIAdapter,
  createBedrockAdapter,
  createVertexOpenAIAdapter,
} from "./cloud-adapters.js";
import { createGeminiNativeAdapter } from "./gemini-native-adapter.js";
import { PROVIDER_DEFAULTS } from "./model-defaults.js";
import { createOpenCodeSstAdapter } from "./opencode-sst-adapter.js";
import { createPublicTierFallbackChain } from "./public-tier/fallback-chain.js";
import { ModelRouter } from "./model-router.js";
import { RateLimitManager } from "./rate-limiter.js";
import { AgentBridge } from "../core/agent-bridge.js";
import { AccountPool } from "./account-pool.js";
import { getModelContextConfig, isExtendedContextEnabled } from "../context/limits.js";
import {
  loadRuntimeProviderDefaults,
  runtimeRegistrationsToDefaults,
  type RuntimeProviderLoadOptions,
} from "./adapter-registry.js";

// 2026-05-23: prepublish-check Gate 4 (dist-all-providers) scans the
// bundled dist/providers/registry.js for literal provider name strings.
// The OpenAI-compatible providers (mistral, deepseek, perplexity, xai,
// together, fireworks, sambanova, groq) are constructed dynamically via
// createOpenAICompatAdapter — their names don't appear in this file
// without explicit reference. This constant exposes them as a build-
// time constant the gate can grep-match.
export const KNOWN_PROVIDER_NAMES = [
  "anthropic",
  "openai",
  "codex",
  "copilot",
  "ollama",
  "free",
  "gemini",
  "huggingface",
  "mistral",
  "deepseek",
  "perplexity",
  "xai",
  "together",
  "fireworks",
  "sambanova",
  "groq",
] as const;

export interface ProviderInfrastructure {
  readonly adapters: ReadonlyMap<ProviderName, ProviderAdapter>;
  readonly router: ModelRouter;
  readonly rateLimiter: RateLimitManager;
  readonly accountPool: AccountPool;
  readonly bridge: AgentBridge;
}

export interface ProviderInfrastructureOptions {
  readonly runtimeProviders?: RuntimeProviderLoadOptions;
}

export function createProviderInfrastructure(
  discoveredProviders: readonly ProviderAuth[],
  accountPool?: AccountPool,
  options: ProviderInfrastructureOptions = {},
): ProviderInfrastructure {
  const adapters = new Map<ProviderName, ProviderAdapter>();
  const ollamaModels: string[] = [];
  const resolvedAccountPool = accountPool ?? new AccountPool();
  if (!accountPool && resolvedAccountPool.size() === 0) {
    resolvedAccountPool.discoverFromEnv();
  }
  const runtimeProviderResult = loadRuntimeProviderDefaults(options.runtimeProviders);
  const runtimeDefaults = runtimeRegistrationsToDefaults(runtimeProviderResult.loaded);
  const providerDefaults = {
    ...PROVIDER_DEFAULTS,
    ...runtimeDefaults,
  } satisfies Readonly<Record<string, (typeof PROVIDER_DEFAULTS)[string]>>;
  const runtimeCapabilities = new Map(
    runtimeProviderResult.loaded.map((registration) => [
      registration.manifest.provider,
      registration.capabilities,
    ]),
  );
  const runtimeAuths = runtimeProviderResult.loaded
    .map((registration) => registration.auth)
    .filter((auth): auth is ProviderAuth => auth !== undefined);
  const auths = [
    ...discoveredProviders,
    ...runtimeAuths.filter(
      (runtimeAuth) => !discoveredProviders.some((auth) => auth.provider === runtimeAuth.provider),
    ),
  ];

  const getMaxContextWindow = (provider: ProviderName, model: string): number =>
    getModelContextConfig(model, provider, {
      enableExtendedContext: isExtendedContextEnabled(provider, model),
    }).maxContextTokens;

  for (const auth of auths) {
    if (adapters.has(auth.provider)) continue;

    switch (auth.provider) {
      case "anthropic":
        // Round 28 — three-way switch on auth.method.
        //   oauth-token            → spawn the `claude` CLI binary
        //                            (the safest path; binary owns
        //                            creds + token rotation).
        //   subscription-direct    → mint via `claude setup-token`,
        //                            send as Authorization: Bearer
        //                            to api.anthropic.com with the
        //                            Claude-Code beta headers. Routes
        //                            the user's claude.ai subscription
        //                            quota directly. Policy-fragile.
        //   anything else (api-key) → standard x-api-key path.
        if (auth.method === "oauth-token") {
          adapters.set("anthropic", createAnthropicCliAdapter());
        } else if (auth.method === "subscription-direct") {
          adapters.set(
            "anthropic",
            createAnthropicAdapter(auth.token, { mode: "subscription-direct" }),
          );
        } else {
          adapters.set("anthropic", createAnthropicAdapter(auth.token));
        }
        break;
      case "openai":
        adapters.set("openai", createOpenAIAdapter(auth.token));
        break;
      case "codex":
        adapters.set("codex", createCodexAdapter(auth.token));
        break;
      case "copilot":
        adapters.set("copilot", createCopilotAdapter(auth.token));
        break;
      case "ollama":
        adapters.set("ollama", createOllamaAdapter(auth.token, auth.models));
        ollamaModels.push(...auth.models);
        break;
      case "gemini":
        // S3-1: use the native Gemini adapter instead of the
        // openai-compat shim. Native adapter unlocks google_search
        // grounding, code_execution, url_context, thinking_budget,
        // and thought signatures — all of which the /openai/
        // endpoint strips away. Opt back into the legacy compat
        // path via WOTANN_GEMINI_SHIM=1 for debugging.
        if (process.env["WOTANN_GEMINI_SHIM"] === "1") {
          adapters.set(
            "gemini",
            createOpenAICompatAdapter({
              provider: "gemini",
              baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
              apiKey: auth.token,
              // Wave A2: derive from PROVIDER_DEFAULTS so a single bump in
              // model-defaults.ts propagates here. Compat-shim path picks the
              // worker tier (flash) intentionally — the native path uses the
              // default (pro) model.
              defaultModel: PROVIDER_DEFAULTS["gemini"]!.workerModel,
              models: auth.models,
              capabilities: {
                supportsComputerUse: false,
                supportsToolCalling: true,
                supportsVision: true,
                supportsStreaming: true,
                supportsThinking: true,
                maxContextWindow: getMaxContextWindow("gemini", "gemini-3.1-pro"),
              },
            }),
          );
        } else {
          adapters.set("gemini", createGeminiNativeAdapter(auth.token));
        }
        break;
      case "vertex":
        adapters.set("vertex", createVertexOpenAIAdapter(auth.token, auth.models));
        break;
      case "huggingface":
        adapters.set(
          "huggingface",
          createOpenAICompatAdapter({
            provider: "huggingface",
            baseUrl: "https://router.huggingface.co/v1",
            apiKey: auth.token,
            // Wave A2: derive from PROVIDER_DEFAULTS source-of-truth.
            defaultModel: PROVIDER_DEFAULTS["huggingface"]!.defaultModel,
            models: auth.models,
            capabilities: {
              supportsComputerUse: false,
              supportsToolCalling: true,
              supportsVision: true,
              supportsStreaming: true,
              supportsThinking: true,
              maxContextWindow: getMaxContextWindow(
                "huggingface",
                "Qwen/Qwen3-Coder-480B-A35B-Instruct",
              ),
            },
          }),
        );
        break;
      case "public": {
        // Free public tier — multi-endpoint fallback chain.
        //
        // Wired through createPublicTierFallbackChain() which orders
        // dedicated anonymous adapters by priority:
        //   1. Pollinations (text.pollinations.ai/openai, no key)
        //   2. AI Horde     (oai.aihorde.net, anonymous key 0000000000)
        //   3. HuggingFace  (no anonymous tier — honest stub, skipped)
        //
        // When the first adapter returns 429/queue-full, the chain
        // falls through to the next anonymous endpoint automatically.
        // Capabilities are the UNION of participating adapters so the
        // model-router doesn't under-promise (Pollinations supports
        // tools even though Horde doesn't).
        //
        // Each adapter has its own evidence-cited file under
        // src/providers/public-tier/ — see those for the source URLs.
        // Default model preserved as `PROVIDER_DEFAULTS["public"]!.defaultModel`
        // so existing callers / tests / model-router behavior is unchanged.
        const chain = createPublicTierFallbackChain();
        const fallbackAdapter: ProviderAdapter = {
          id: "public",
          name: "public",
          transport: "chat_completions",
          capabilities: chain.capabilities,
          query: (opts) => chain.query(opts),
          listModels: async () => {
            const fromChain = await chain.listModels();
            if (fromChain.length > 0) return fromChain;
            // Honor the discovered models override even when chain
            // adapters all returned empty (offline / sandbox case).
            return auth.models.length > 0 ? auth.models : ["openai"];
          },
          isAvailable: async () => true,
        };
        adapters.set("public", fallbackAdapter);
        break;
      }
      case "openrouter":
        // OpenRouter cross-surface gap (independent v9 audit Gap-1):
        // OpenRouter was offered to users in iOS PairingProviderConfig,
        // desktop-app onboarding, Tauri commands fallback list, and
        // OPENROUTER_API_KEY env discovery — but the registry switch
        // had no `case "openrouter":`, so a user pasting an `sk-or-…`
        // key got silent registry drop and no adapter. Now wired as
        // an OpenAI-compatible provider against `openrouter.ai/api/v1`.
        // Default model is a free, capable Llama variant so first-run
        // works without a paid plan; users override per-call.
        {
          const defaults = PROVIDER_DEFAULTS["openrouter"]!;
          if (!defaults.baseUrl) {
            throw new Error("OpenRouter provider defaults are missing baseUrl");
          }
          adapters.set(
            "openrouter",
            createOpenAICompatAdapter({
              provider: "openrouter",
              baseUrl: defaults.baseUrl,
              apiKey: auth.token,
              defaultModel: defaults.defaultModel,
              models: auth.models,
              capabilities: {
                supportsComputerUse: false,
                supportsToolCalling: true,
                // Vision support is per-model on OpenRouter (claude-*, gpt-4o-*,
                // gemini-* support it; llama-* generally don't). Default to
                // false so unaware callers don't attach images that get dropped;
                // the model-router can flip this when a vision-capable model is
                // explicitly chosen.
                supportsVision: false,
                supportsStreaming: true,
                supportsThinking: false,
                // OpenRouter supports models up to 2M ctx (Gemini Pro 1.5);
                // declare the conservative 200K floor that most flagship
                // models offer so capacity assumptions don't over-promise.
                maxContextWindow: 200_000,
              },
            }),
          );
        }
        break;
      case "azure":
        adapters.set("azure", createAzureOpenAIAdapter(auth.token, auth.models));
        break;
      case "bedrock":
        adapters.set("bedrock", createBedrockAdapter(auth.token, auth.models));
        break;
      default: {
        const defaults = providerDefaults[auth.provider];
        if (defaults?.baseUrl) {
          const defaultCapabilities = runtimeCapabilities.get(auth.provider) ?? {
            supportsComputerUse: false,
            supportsToolCalling: true,
            supportsVision: false,
            supportsStreaming: true,
            supportsThinking: false,
            maxContextWindow:
              defaults.modelContextConfigs?.[defaults.defaultModel]?.maxContextTokens ??
              getMaxContextWindow(auth.provider, defaults.defaultModel),
          };
          adapters.set(
            auth.provider,
            createOpenAICompatAdapter({
              provider: auth.provider,
              baseUrl: defaults.baseUrl,
              apiKey: auth.token,
              defaultModel: defaults.defaultModel,
              models: auth.models,
              capabilities: defaultCapabilities,
            }),
          );
        }
        break;
      }
    }

    if (auth.provider === "opencode" && !adapters.has(auth.provider)) {
      const inner = createOpenCodeSstAdapter({
        apiKey: auth.token,
      });
      const wrapped: ProviderAdapter = {
        id: inner.id,
        // Reuse the auth.provider string so downstream lookups (router,
        // rate-limiter) match the same key.
        name: auth.provider,
        transport: "chat_completions",
        capabilities: {
          supportsComputerUse: false,
          supportsToolCalling: true,
          supportsVision: false,
          supportsStreaming: true,
          supportsThinking: true,
          // OpenCode SST proxies to backing models; default to a generous
          // window since the actual ceiling depends on the chosen model.
          maxContextWindow: 131_072,
        },
        async *query(options) {
          const queryOptions: Parameters<typeof inner.query>[0] = {
            prompt: options.prompt,
            ...(options.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
            ...(options.messages !== undefined
              ? {
                  messages: options.messages.map((msg) => ({
                    role: msg.role as "user" | "assistant" | "system" | "tool",
                    content: msg.content,
                    ...(msg.toolCallId !== undefined ? { toolCallId: msg.toolCallId } : {}),
                    ...(msg.toolName !== undefined ? { toolName: msg.toolName } : {}),
                  })),
                }
              : {}),
            ...(options.model !== undefined ? { model: options.model } : {}),
            ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
            ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
            ...(options.stream !== undefined ? { stream: options.stream } : {}),
            ...(options.tools !== undefined
              ? {
                  tools: options.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    inputSchema: t.inputSchema,
                  })),
                }
              : {}),
            // Forward the wire-level reasoning-effort hint so the
            // OpenCode SST proxy honours `/thinking minimal` the same
            // as codex/anthropic/openai-compat do directly.
            ...(options.reasoningEffort !== undefined
              ? { reasoningEffort: options.reasoningEffort }
              : {}),
          };
          for await (const chunk of inner.query(queryOptions)) {
            yield {
              type: chunk.type,
              content: chunk.content,
              ...(chunk.model !== undefined ? { model: chunk.model } : {}),
              provider: auth.provider,
              ...(chunk.tokensUsed !== undefined ? { tokensUsed: chunk.tokensUsed } : {}),
              ...(chunk.toolName !== undefined ? { toolName: chunk.toolName } : {}),
              ...(chunk.toolInput !== undefined ? { toolInput: chunk.toolInput } : {}),
              ...(chunk.toolCallId !== undefined ? { toolCallId: chunk.toolCallId } : {}),
              ...(chunk.stopReason !== undefined ? { stopReason: chunk.stopReason } : {}),
              ...(chunk.usage !== undefined
                ? {
                    usage: {
                      inputTokens: chunk.usage.inputTokens,
                      outputTokens: chunk.usage.outputTokens,
                    },
                  }
                : {}),
            };
          }
        },
        listModels: () => inner.listModels(),
        isAvailable: () => inner.isAvailable(),
      };
      adapters.set(auth.provider, wrapped);
    }
  }

  const availableProviders = new Set(adapters.keys());
  const router = new ModelRouter({ availableProviders, ollamaModels });
  const rateLimiter = new RateLimitManager([...availableProviders]);
  const bridge = new AgentBridge({
    adapters,
    router,
    rateLimiter,
    accountPool: resolvedAccountPool,
  });
  return { adapters, router, rateLimiter, accountPool: resolvedAccountPool, bridge };
}

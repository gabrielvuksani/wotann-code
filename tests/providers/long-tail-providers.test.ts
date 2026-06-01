/**
 * Long-tail provider unblock — verifies that registry adapter creation
 * and config env detection iterate PROVIDER_DEFAULTS rather than the
 * 8-case switch / 8-key allowlist that previously hid 14 providers.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createProviderInfrastructure } from "../../src/providers/registry.js";
import { loadConfigFromEnv } from "../../src/core/config.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";
import { isForbiddenTrustLayerProvider } from "../../src/providers/fallback-chain.js";
import type { ProviderAuth } from "../../src/core/types.js";

function authFor(provider: string, token: string, models: readonly string[] = []): ProviderAuth {
  return {
    provider,
    method: "api-key",
    token,
    billing: "api-key",
    transport: "chat_completions",
    models,
  };
}

describe("registry: long-tail providers reach an adapter via openai-compat default", () => {
  it("produces a Mistral adapter from a Mistral ProviderAuth", () => {
    const infra = createProviderInfrastructure([
      authFor("mistral", "ml-test-key", ["mistral-large-3", "codestral"]),
    ]);
    const adapter = infra.adapters.get("mistral");
    expect(adapter).toBeDefined();
    expect(adapter!.name).toBe("mistral");
    expect(adapter!.transport).toBe("chat_completions");
  });

  it("produces a DeepSeek adapter from a DeepSeek ProviderAuth", () => {
    const infra = createProviderInfrastructure([
      authFor("deepseek", "ds-test-key", ["deepseek-v4"]),
    ]);
    const adapter = infra.adapters.get("deepseek");
    expect(adapter).toBeDefined();
    expect(adapter!.name).toBe("deepseek");
  });

  it("produces adapters for the documented OpenAI-compat long-tail set", () => {
    const longTail = [
      "xai",
      "groq",
      "cerebras",
      "together",
      "fireworks",
      "perplexity",
      "sambanova",
      "nvidia",
    ];
    const infra = createProviderInfrastructure(
      longTail.map((p) => authFor(p, `${p}-test-key`)),
    );
    for (const provider of longTail) {
      expect(infra.adapters.get(provider), `missing adapter for ${provider}`).toBeDefined();
    }
  });

  it("keeps OpenAI-compatible long-tail base URLs in provider defaults", () => {
    const longTail = [
      "mistral",
      "deepseek",
      "xai",
      "groq",
      "free",
      "cerebras",
      "together",
      "fireworks",
      "perplexity",
      "sambanova",
      "nvidia",
      "openrouter",
      "huggingface",
    ];

    for (const provider of longTail) {
      expect(PROVIDER_DEFAULTS[provider]?.baseUrl, `missing baseUrl for ${provider}`).toMatch(/^https:\/\//);
    }
  });

  it("produces adapters for every PROVIDER_DEFAULTS entry that advertises env credentials", () => {
    const envConfiguredProviders = Object.entries(PROVIDER_DEFAULTS)
      .filter(([provider, defaults]) =>
        defaults.envKeys.length > 0 && !isForbiddenTrustLayerProvider(provider))
      .map(([provider]) => provider);
    const infra = createProviderInfrastructure(
      envConfiguredProviders.map((provider) => authFor(provider, `${provider}-test-key`)),
    );
    for (const provider of envConfiguredProviders) {
      expect(infra.adapters.get(provider), `missing adapter for ${provider}`).toBeDefined();
    }
  });

  it("registers cloud adapters instead of silently dropping Vertex, Azure, or Bedrock", () => {
    const infra = createProviderInfrastructure([
      authFor("vertex", "vertex-token", ["gemini-3.1-pro"]),
      authFor("azure", "azure-token", ["gpt-5"]),
      authFor("bedrock", "bedrock-access-key", ["anthropic.claude-sonnet-4-7"]),
    ]);
    expect(infra.adapters.get("vertex")?.name).toBe("vertex");
    expect(infra.adapters.get("azure")?.name).toBe("azure");
    expect(infra.adapters.get("bedrock")?.name).toBe("bedrock");
  });

  it("does not register an adapter for an unknown long-tail provider with no baseUrl", () => {
    const infra = createProviderInfrastructure([
      authFor("not-a-real-provider", "fake-key"),
    ]);
    expect(infra.adapters.get("not-a-real-provider")).toBeUndefined();
  });
});

describe("config.loadConfigFromEnv: iterates PROVIDER_DEFAULTS env keys", () => {
  const allKeys = Object.values(PROVIDER_DEFAULTS).flatMap((d) => d.envKeys);

  beforeEach(() => {
    for (const key of allKeys) vi.stubEnv(key, "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    vi.stubEnv("GOOGLE_AI_API_KEY", "");
    vi.stubEnv("HUGGING_FACE_HUB_TOKEN", "");
    vi.stubEnv("OLLAMA_URL", "");
    vi.stubEnv("OLLAMA_HOST", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("detects mistral when only MISTRAL_API_KEY is set", () => {
    vi.stubEnv("MISTRAL_API_KEY", "ml-only-key");
    const config = loadConfigFromEnv();
    expect(config.providers?.["mistral"]).toMatchObject({
      enabled: true,
      apiKey: "ml-only-key",
    });
  });

  it("detects deepseek when only DEEPSEEK_API_KEY is set", () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "ds-only-key");
    const config = loadConfigFromEnv();
    expect(config.providers?.["deepseek"]).toMatchObject({
      enabled: true,
      apiKey: "ds-only-key",
    });
  });

  it("detects xai when only XAI_API_KEY is set", () => {
    vi.stubEnv("XAI_API_KEY", "xai-only-key");
    const config = loadConfigFromEnv();
    expect(config.providers?.["xai"]).toMatchObject({
      enabled: true,
      apiKey: "xai-only-key",
    });
  });

  it("detects every long-tail provider when its declared env key is set", () => {
    const longTailKeys: ReadonlyArray<readonly [string, string]> = [
      ["vertex", "GOOGLE_APPLICATION_CREDENTIALS"],
      ["mistral", "MISTRAL_API_KEY"],
      ["deepseek", "DEEPSEEK_API_KEY"],
      ["xai", "XAI_API_KEY"],
      ["cerebras", "CEREBRAS_API_KEY"],
      ["together", "TOGETHER_API_KEY"],
      ["fireworks", "FIREWORKS_API_KEY"],
      ["perplexity", "PERPLEXITY_API_KEY"],
      ["sambanova", "SAMBANOVA_API_KEY"],
      ["groq", "GROQ_API_KEY"],
      ["nvidia", "NVIDIA_API_KEY"],
      ["azure", "AZURE_OPENAI_API_KEY"],
      ["bedrock", "AWS_ACCESS_KEY_ID"],
    ];
    for (const [, key] of longTailKeys) {
      vi.stubEnv(key, `${key}-value`);
    }
    const config = loadConfigFromEnv();
    for (const [provider, key] of longTailKeys) {
      expect(config.providers?.[provider], `missing config for ${provider}`).toMatchObject({
        enabled: true,
        apiKey: `${key}-value`,
      });
    }
  });

  // Behavior change (2026-05-18 user directive, security-reviewed):
  // a bare CLAUDE_CODE_OAUTH_TOKEN no longer silently enables
  // anthropic. That on-device subscription auto-recognition — and its
  // latent { enabled:true, apiKey:undefined } broken provider — was
  // removed. Anthropic is enabled ONLY by its explicit registry
  // envKey (ANTHROPIC_API_KEY) or an explicit `wotann login`.
  it("does NOT enable anthropic from a bare CLAUDE_CODE_OAUTH_TOKEN", () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oat01-test");
    const config = loadConfigFromEnv();
    expect(config.providers?.["anthropic"]).toBeUndefined();
  });

  it("enables anthropic ONLY via the explicit ANTHROPIC_API_KEY registry envKey", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-explicit");
    const config = loadConfigFromEnv();
    expect(config.providers?.["anthropic"]?.enabled).toBe(true);
    expect(config.providers?.["anthropic"]?.apiKey).toBe("sk-ant-explicit");
  });
});

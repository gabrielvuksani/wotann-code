/**
 * Free public tier (Pollinations.ai anonymous) — discovery, registry,
 * adapter, and preset coverage.
 *
 * Verifies the always-on no-API-key path:
 *  - PROVIDER_DEFAULTS["public"] exists with the canonical model alias
 *  - discoverProviders() always includes "public" (no env keys required)
 *  - WOTANN_DISABLE_PUBLIC=1 opts out for sandboxes / CI
 *  - registry produces an OpenAI-compat adapter for "public"
 *  - the adapter's POST request omits the Authorization header (the
 *    Pollinations anonymous endpoint rejects malformed bearer tokens)
 *  - the adapter targets text.pollinations.ai/openai
 *  - 429 responses surface a clear, actionable error chunk
 *  - preset-library.getPreset("public") matches the source-of-truth
 *
 * QB #6 honest failures: tests fail loudly on absence; no soft-skip.
 * QB #7 per-call state: each test stubs/unstubs env in beforeEach.
 * QB #11 sibling-site scan: long-tail-providers.test.ts iterates
 *   PROVIDER_DEFAULTS — adding "public" means that test file already
 *   covers config-detection for empty-envKeys providers without
 *   incident (envKeys=[] makes loadConfigFromEnv skip the entry).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  discoverProviders,
  formatFullStatus,
} from "../../src/providers/discovery.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";
import { createProviderInfrastructure } from "../../src/providers/registry.js";
import { getPreset } from "../../src/providers/preset-library.js";
import type { ProviderAuth } from "../../src/core/types.js";

const NO_CLI = { checkClaudeCli: () => false } as const;

describe("Free public tier — model-defaults entry", () => {
  it("PROVIDER_DEFAULTS['public'] is defined with the anonymous-tier model alias", () => {
    const entry = PROVIDER_DEFAULTS["public"];
    expect(entry).toBeDefined();
    expect(entry!.defaultModel).toBe("openai");
    expect(entry!.workerModel).toBe("openai");
    // No env keys — always-on at discovery time.
    expect(entry!.envKeys).toEqual([]);
    expect(entry!.label.toLowerCase()).toContain("free");
  });

  it("'public' is the LAST entry in PROVIDER_DEFAULTS so real keys win at detection", () => {
    const keys = Object.keys(PROVIDER_DEFAULTS);
    expect(keys.at(-1)).toBe("public");
  });
});

describe("Free public tier — discovery", () => {
  beforeEach(() => {
    // Clear every API key so we test the bare-no-keys path.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CODEX_API_KEY", "");
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("OLLAMA_URL", "http://127.0.0.1:99999");
    vi.stubEnv("OLLAMA_HOST", "http://127.0.0.1:99999");
    vi.stubEnv("CEREBRAS_API_KEY", "");
    vi.stubEnv("GROQ_API_KEY", "");
    vi.stubEnv("GOOGLE_AI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("HF_TOKEN", "");
    vi.stubEnv("HUGGINGFACE_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("CODEX_HOME", "");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent/path");
    vi.stubEnv("WOTANN_DISABLE_PUBLIC", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("includes 'public' even when no API keys are configured", async () => {
    const providers = await discoverProviders(NO_CLI);
    const pub = providers.find((p) => p.provider === "public");
    expect(pub).toBeDefined();
    expect(pub!.billing).toBe("free");
    expect(pub!.method).toBe("local");
    // No bearer token — the empty string is the discovery-time
    // signal that the adapter should skip the Authorization header.
    expect(pub!.token).toBe("");
    expect(pub!.models).toContain("openai");
    expect(pub!.transport).toBe("chat_completions");
  });

  it("places 'public' last so real providers (when configured) come first", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    const providers = await discoverProviders(NO_CLI);
    const lastIdx = providers.length - 1;
    expect(providers[lastIdx]?.provider).toBe("public");
    // Anthropic is present *before* public.
    const anthropicIdx = providers.findIndex((p) => p.provider === "anthropic");
    expect(anthropicIdx).toBeGreaterThanOrEqual(0);
    expect(anthropicIdx).toBeLessThan(lastIdx);
  });

  it("WOTANN_DISABLE_PUBLIC=1 omits the public tier (CI / sandbox opt-out)", async () => {
    vi.stubEnv("WOTANN_DISABLE_PUBLIC", "1");
    const providers = await discoverProviders(NO_CLI);
    const pub = providers.find((p) => p.provider === "public");
    expect(pub).toBeUndefined();
  });

  it("formatFullStatus surfaces 'public' as available even on a bare install", async () => {
    const detected = await discoverProviders(NO_CLI);
    const statuses = formatFullStatus(detected);
    const pub = statuses.find((s) => s.provider === "public");
    expect(pub).toBeDefined();
    expect(pub!.available).toBe(true);
  });
});

describe("Free public tier — registry adapter wiring", () => {
  function publicAuth(): ProviderAuth {
    return {
      provider: "public",
      method: "local",
      token: "",
      billing: "free",
      transport: "chat_completions",
      models: ["openai"],
    };
  }

  it("createProviderInfrastructure produces a 'public' adapter with chat_completions transport", () => {
    const infra = createProviderInfrastructure([publicAuth()]);
    const adapter = infra.adapters.get("public");
    expect(adapter).toBeDefined();
    expect(adapter!.name).toBe("public");
    expect(adapter!.transport).toBe("chat_completions");
    expect(adapter!.capabilities.supportsStreaming).toBe(true);
    expect(adapter!.capabilities.supportsToolCalling).toBe(true);
  });
});

describe("Free public tier — adapter wire format", () => {
  function publicAuth(): ProviderAuth {
    return {
      provider: "public",
      method: "local",
      token: "",
      billing: "free",
      transport: "chat_completions",
      models: ["openai"],
    };
  }

  /**
   * Build an SSE response body exposing a single text delta plus a
   * terminal `[DONE]` marker. Mirrors what Pollinations' anonymous
   * endpoint streams back in practice.
   */
  function makeStreamResponse(): Response {
    const sse =
      'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}\n\n' +
      "data: [DONE]\n\n";
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("POSTs to text.pollinations.ai/openai/chat/completions with NO Authorization header", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => makeStreamResponse());
    const infra = createProviderInfrastructure([publicAuth()]);
    const adapter = infra.adapters.get("public")!;

    const out: string[] = [];
    for await (const chunk of adapter.query({ prompt: "hello" })) {
      if (chunk.type === "text") out.push(chunk.content);
    }
    expect(out.join("")).toBe("hi");

    // Round 60: pollinations adapter now probes /models for default-model
    // resolution before the chat call. Find the chat-completions call from
    // among the calls (rather than asserting exactly 1 — there's a probe).
    const chatCall = fetchSpy.mock.calls.find((c) =>
      String(c[0]).includes("/openai/chat/completions"),
    );
    expect(chatCall).toBeDefined();
    const [calledUrl, init] = chatCall!;
    expect(String(calledUrl)).toBe(
      "https://text.pollinations.ai/openai/chat/completions",
    );
    const headers = (init as RequestInit).headers as Record<string, string>;
    // The crucial assertion: no Authorization header on the no-auth path.
    // Pollinations' anonymous endpoint rejects "Authorization: Bearer "
    // with status 401, so omitting the header entirely is required.
    expect(headers["Authorization"]).toBeUndefined();
    expect(headers["authorization"]).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("surfaces 429 as a rate_limited error chunk pointing to higher-limit providers", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ error: "Queue full", status: 429 }),
          {
            status: 429,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    const infra = createProviderInfrastructure([publicAuth()]);
    const adapter = infra.adapters.get("public")!;

    const errors: string[] = [];
    let errorCode: string | undefined;
    for await (const chunk of adapter.query({ prompt: "hi" })) {
      if (chunk.type === "error") {
        errors.push(chunk.content);
        errorCode = chunk.code;
      }
    }
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("Free public tier rate-limit");
    expect(errors[0]).toContain("ANTHROPIC_API_KEY");
    expect(errors[0]).toContain("Ollama");
    expect(errorCode).toBe("rate_limited");
  });
});

describe("Free public tier — preset-library entry", () => {
  it("getPreset('public') returns a none-auth preset pointed at Pollinations", () => {
    const preset = getPreset("public");
    expect(preset).not.toBeNull();
    expect(preset!.authMethod).toBe("none");
    expect(preset!.baseUrl).toBe("https://text.pollinations.ai/openai");
    expect(preset!.defaultModel).toBe("openai");
    expect(preset!.envKeys).toEqual([]);
  });
});

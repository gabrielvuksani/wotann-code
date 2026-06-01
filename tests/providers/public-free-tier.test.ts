/**
 * Legacy public tier (Pollinations.ai anonymous) quarantine coverage.
 *
 * Verifies the legacy implementation remains isolated from product paths:
 *  - PROVIDER_DEFAULTS["public"] exists with the canonical model alias
 *  - discoverProviders() never includes "public"
 *  - registry excludes "public"
 *  - the adapter's POST request omits the Authorization header (the
 *    Pollinations anonymous endpoint rejects malformed bearer tokens)
 *  - the adapter targets text.pollinations.ai/openai
 *  - 429 responses surface a clear, actionable error chunk
 *  - preset-library.getPreset("public") is quarantined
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
import { createPollinationsAdapter } from "../../src/providers/public-tier/pollinations.js";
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

describe("Legacy public tier — discovery quarantine", () => {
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

  it("does not include 'public' when no API keys are configured", async () => {
    const providers = await discoverProviders(NO_CLI);
    const pub = providers.find((p) => p.provider === "public");
    expect(pub).toBeUndefined();
  });

  it("does not append 'public' after real providers", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    const providers = await discoverProviders(NO_CLI);
    expect(providers.map((provider) => provider.provider)).toEqual(["anthropic"]);
  });

  it("formatFullStatus does not advertise 'public' on a bare install", async () => {
    const detected = await discoverProviders(NO_CLI);
    const statuses = formatFullStatus(detected);
    const pub = statuses.find((s) => s.provider === "public");
    expect(pub).toBeUndefined();
  });
});

describe("Legacy public tier — registry quarantine", () => {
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

  it("createProviderInfrastructure excludes the anonymous adapter", () => {
    const infra = createProviderInfrastructure([publicAuth()]);
    expect(infra.adapters.has("public")).toBe(false);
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
    const adapter = createPollinationsAdapter();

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

  it("surfaces the legacy adapter's anonymous rate-limit error honestly", async () => {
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
    const adapter = createPollinationsAdapter();

    const errors: string[] = [];
    let errorCode: string | undefined;
    for await (const chunk of adapter.query({ prompt: "hi" })) {
      if (chunk.type === "error") {
        errors.push(chunk.content);
        errorCode = chunk.code;
      }
    }
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("anonymous tier rate-limited");
    expect(errorCode).toBe("rate_limited");
  });
});

describe("Legacy public tier — preset-library quarantine", () => {
  it("getPreset('public') does not expose an anonymous route", () => {
    expect(getPreset("public")).toBeNull();
  });
});

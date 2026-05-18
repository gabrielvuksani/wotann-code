import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { discoverProviders, formatFullStatus, discoverOllamaModels } from "../../src/providers/discovery.js";

// Suppress Claude CLI detection so tests don't depend on local CLI install.
const NO_CLI = { checkClaudeCli: () => false } as const;

describe("Provider Discovery", () => {
  beforeEach(() => {
    // Clear all provider env vars.
    //
    // Round 9 fix (Quality Bar #13): point OLLAMA_HOST at an
    // unreachable URL so `discoverProviders` doesn't pick up the
    // dev's actual local Ollama install. Previously this test
    // blanked OLLAMA_URL/OLLAMA_HOST to "" which falls through to
    // the default "127.0.0.1:11434" probe — and on a developer
    // machine running Ollama, that probe succeeds and silently
    // injects an unexpected provider, breaking the
    // "no providers configured" + "ollama inactive" assertions.
    // Using port 99999 forces a connection-refused on every host.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CODEX_API_KEY", "");
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("OLLAMA_URL", "http://127.0.0.1:99999");
    vi.stubEnv("OLLAMA_HOST", "http://127.0.0.1:99999");
    vi.stubEnv("AZURE_OPENAI_API_KEY", "");
    vi.stubEnv("AZURE_OPENAI_ENDPOINT", "");
    vi.stubEnv("AWS_REGION", "");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "");
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "");
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "");
    vi.stubEnv("CEREBRAS_API_KEY", "");
    vi.stubEnv("GROQ_API_KEY", "");
    vi.stubEnv("GOOGLE_AI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("HF_TOKEN", "");
    vi.stubEnv("HUGGINGFACE_API_KEY", "");
    vi.stubEnv("HUGGING_FACE_HUB_TOKEN", "");
    vi.stubEnv("NVIDIA_API_KEY", "");
    vi.stubEnv("NGC_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("CODEX_HOME", "");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent/path");
    // Free public tier (Pollinations.ai anonymous endpoint) is
    // always-on by design. Disable it for the bare-no-keys
    // assertions below so the test still pins "no providers
    // configured" semantics. Coverage of the public tier itself
    // lives in tests/providers/public-free-tier.test.ts.
    vi.stubEnv("WOTANN_DISABLE_PUBLIC", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("discoverProviders", () => {
    // Behavior change (2026-05-18 user directive): WOTANN no longer
    // silently registers an Anthropic subscription from a peer tool's
    // CLAUDE_CODE_OAUTH_TOKEN env var or the `claude` CLI being on
    // PATH. This test previously asserted that silent detection; it
    // now asserts the silent detection is GONE. Explicit auth
    // (ANTHROPIC_API_KEY / `wotann login`) is covered separately.
    it("does NOT register an Anthropic subscription from CLAUDE_CODE_OAUTH_TOKEN alone", async () => {
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-test-token");
      // CLI also reported present — must remain irrelevant.
      const providers = await discoverProviders({ checkClaudeCli: () => true });

      const oauthAnthropic = providers.find(
        (p) => p.provider === "anthropic" && p.method === "oauth-token",
      );
      expect(oauthAnthropic).toBeUndefined();
      expect(
        providers.filter((p) => p.provider === "anthropic" && p.billing === "subscription"),
      ).toEqual([]);
      // ANTHROPIC_API_KEY is blanked in beforeEach, so with no explicit
      // intent there is no Anthropic provider at all.
      expect(providers.filter((p) => p.provider === "anthropic")).toEqual([]);
    });

    it("detects Anthropic API key", async () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
      const providers = await discoverProviders(NO_CLI);

      const anthropic = providers.find(
        (p) => p.provider === "anthropic" && p.method === "api-key",
      );
      expect(anthropic).toBeDefined();
      expect(anthropic?.billing).toBe("api-key");
    });

    // Behavior change (2026-05-18 user directive): even with a peer
    // tool's CLAUDE_CODE_OAUTH_TOKEN present AND the CLI on PATH, the
    // ONLY Anthropic provider that registers is the explicit
    // api-key one. The silent oauth-token/subscription entry is gone.
    it("registers ONLY the explicit api-key Anthropic provider, never a silent oauth-token one", async () => {
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-token");
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
      const providers = await discoverProviders({ checkClaudeCli: () => true });

      const anthropic = providers.filter((p) => p.provider === "anthropic");
      expect(anthropic).toHaveLength(1);
      expect(anthropic[0]?.method).toBe("api-key");
      expect(anthropic[0]?.billing).toBe("api-key");
      expect(anthropic[0]?.priority).toBe(1);
      expect(anthropic.map((p) => p.method)).not.toContain("oauth-token");
    });

    it("detects OpenAI", async () => {
      vi.stubEnv("OPENAI_API_KEY", "sk-openai-test");
      const providers = await discoverProviders(NO_CLI);

      const openai = providers.find((p) => p.provider === "openai");
      expect(openai).toBeDefined();
      expect(openai?.transport).toBe("chat_completions");
    });

    it("detects GitHub Copilot via GH_TOKEN with expanded model list", async () => {
      vi.stubEnv("GH_TOKEN", "ghp_test123");
      const providers = await discoverProviders(NO_CLI);

      const copilot = providers.find((p) => p.provider === "copilot");
      expect(copilot).toBeDefined();
      expect(copilot?.billing).toBe("subscription");
      // Verify expanded model list includes models from multiple vendors.
      // Wave DH-3: Copilot catalog uses dotted minor version naming
      // ("claude-sonnet-4.7", not the Anthropic-direct "claude-sonnet-4-7"),
      // matching the GA SKUs Copilot exposes (V14.3 dropped bare
      // "claude-sonnet-4" — retired June 15, 2026). Per-provider literal IDs
      // are correct here because this test asserts the Copilot-specific
      // catalog, not a tier-driven generic selection.
      expect(copilot?.models).toContain("gpt-4.1");
      expect(copilot?.models).toContain("claude-sonnet-4.7");
      expect(copilot?.models).toContain("gemini-2.5-pro");
    });

    it("detects GitHub Copilot via COPILOT_GITHUB_TOKEN", async () => {
      vi.stubEnv("COPILOT_GITHUB_TOKEN", "ghp_copilot_test");
      const providers = await discoverProviders(NO_CLI);

      const copilot = providers.find((p) => p.provider === "copilot");
      expect(copilot).toBeDefined();
    });

    // Azure / Bedrock / Vertex were dropped from the first-class set
    // in the 21→8 provider consolidation. Users wanting those backends
    // reach them through OpenRouter using `<vendor>/<model>` slugs
    // (e.g. `openrouter/azure/gpt-5`). The detection blocks for those
    // env vars were removed from src/providers/discovery.ts; re-add
    // them in a follow-up if any of those providers move back into the
    // first-class union.

    it("detects Google Gemini via GEMINI_API_KEY", async () => {
      vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
      const providers = await discoverProviders(NO_CLI);

      const gemini = providers.find((p) => p.provider === "gemini");
      expect(gemini).toBeDefined();
      expect(gemini?.billing).toBe("free");
      expect(gemini?.models).toContain("gemini-2.5-flash");
    });

    it("detects HuggingFace Inference via HF_TOKEN", async () => {
      vi.stubEnv("HF_TOKEN", "hf_test_token");
      const providers = await discoverProviders(NO_CLI);

      const huggingface = providers.find((p) => p.provider === "huggingface");
      expect(huggingface).toBeDefined();
      expect(huggingface?.models).toContain("meta-llama/Llama-3.3-70B-Instruct");
    });

    it("detects NVIDIA API via NVIDIA_API_KEY", async () => {
      vi.stubEnv("NVIDIA_API_KEY", "nvapi-test-token");
      const providers = await discoverProviders(NO_CLI);

      const nvidia = providers.find((p) => p.provider === "nvidia");
      expect(nvidia).toBeDefined();
      expect(nvidia?.label).toBe("NVIDIA API");
      expect(nvidia?.models).toContain("meta/llama-3.1-70b-instruct");
    });

    it("returns empty array when no providers configured", async () => {
      const providers = await discoverProviders(NO_CLI);
      expect(providers.length).toBe(0);
    });
  });

  describe("formatFullStatus", () => {
    it("shows all 20 providers with active/inactive status", async () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
      const detected = await discoverProviders(NO_CLI);
      const statuses = formatFullStatus(detected);

      // Provider consolidation: 21 → 10 first-class providers
      // (anthropic, openai, codex, copilot, ollama, gemini, openrouter,
      // huggingface, nvidia, public). Long-tail providers reach through
      // OpenRouter; "public" is the always-on Pollinations.ai
      // anonymous tier so a bare install still has chat.
      expect(statuses.length).toBe(10);

      // Anthropic should be active
      const anthropic = statuses.find((s) => s.provider === "anthropic");
      expect(anthropic?.available).toBe(true);

      // OpenRouter inactive (no key set); confirms the escape hatch
      // surfaces in the picker even when unconfigured.
      const openrouter = statuses.find((s) => s.provider === "openrouter");
      expect(openrouter?.available).toBe(false);

      const nvidia = statuses.find((s) => s.provider === "nvidia");
      expect(nvidia?.available).toBe(false);

      // Others should be inactive
      const ollama = statuses.find((s) => s.provider === "ollama");
      expect(ollama?.available).toBe(false);
    });
  });

  describe("discoverOllamaModels", () => {
    it("returns empty array when Ollama is not running", async () => {
      const models = await discoverOllamaModels("http://localhost:99999");
      expect(models).toEqual([]);
    });
  });
});

/**
 * Regression guard: WOTANN must NOT silently register an Anthropic
 * subscription provider just because the `claude` CLI happens to be on
 * PATH (or because a peer tool left CLAUDE_CODE_OAUTH_TOKEN in the env).
 *
 * User directive (2026-05-18): "Fuck automatically recognizing people's
 * subscriptions on device — that's a cesspool of issues — follow the
 * standardized way our competitors do." Anthropic auth is now
 * EXPLICIT-ONLY: an `ANTHROPIC_API_KEY` env var, or an explicit
 * `wotann login`. No CLI-presence sniffing, no scraping a peer tool's
 * OAuth session.
 *
 * If this test ever goes red, the silent on-device subscription
 * detection has been reintroduced into discoverProviders().
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { discoverProviders } from "../../src/providers/discovery.js";

describe("discoverProviders: no silent on-device subscription detection", () => {
  beforeEach(() => {
    // Force the Anthropic auth env vars off so the ONLY thing that
    // could register an Anthropic provider is silent CLI/OAuth-env
    // detection (the behavior we are asserting is gone).
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    // Keep every other provider out of the way so the assertions stay
    // focused on the Anthropic region only.
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CODEX_API_KEY", "");
    vi.stubEnv("CODEX_HOME", "");
    vi.stubEnv("CODEX_AUTH_JSON_PATH", "/nonexistent/path");
    vi.stubEnv("COPILOT_GITHUB_TOKEN", "");
    vi.stubEnv("GH_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("GOOGLE_AI_API_KEY", "");
    vi.stubEnv("HF_TOKEN", "");
    vi.stubEnv("HUGGINGFACE_API_KEY", "");
    vi.stubEnv("HUGGING_FACE_HUB_TOKEN", "");
    vi.stubEnv("NVIDIA_API_KEY", "");
    vi.stubEnv("NGC_API_KEY", "");
    vi.stubEnv("OLLAMA_URL", "http://127.0.0.1:99999");
    vi.stubEnv("OLLAMA_HOST", "http://127.0.0.1:99999");
    vi.stubEnv("WOTANN_DISABLE_PUBLIC", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("does not register an Anthropic subscription even when the claude CLI is present", async () => {
    // checkClaudeCli: () => true simulates `claude` being installed and
    // authenticated on PATH. With ANTHROPIC_API_KEY unset this used to
    // (silently) push a { provider:"anthropic", method:"oauth-token",
    // billing:"subscription", token:"claude-cli-session" } entry.
    const providers = await discoverProviders({ checkClaudeCli: () => true });

    const anthropicSubscriptions = providers.filter(
      (p) => p.provider === "anthropic" && p.billing === "subscription",
    );
    expect(anthropicSubscriptions).toEqual([]);

    const oauthAnthropic = providers.filter(
      (p) => p.provider === "anthropic" && p.method === "oauth-token",
    );
    expect(oauthAnthropic).toEqual([]);

    const cliSessionTokens = providers.filter((p) => p.token === "claude-cli-session");
    expect(cliSessionTokens).toEqual([]);

    // No Anthropic provider at all when there is zero explicit intent.
    expect(providers.filter((p) => p.provider === "anthropic")).toEqual([]);
  });

  it("still registers exactly one Anthropic api-key provider when ANTHROPIC_API_KEY is set", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-explicit");
    // CLI still "present" — it must remain irrelevant; only the
    // explicit api-key path may register a provider.
    const providers = await discoverProviders({ checkClaudeCli: () => true });

    const anthropic = providers.filter((p) => p.provider === "anthropic");
    expect(anthropic).toHaveLength(1);

    const only = anthropic[0];
    expect(only?.method).toBe("api-key");
    expect(only?.billing).toBe("api-key");
    expect(only?.token).toBe("sk-ant-explicit");
    expect(only?.priority).toBe(1);

    // Still no subscription-billed Anthropic entry.
    expect(
      providers.filter((p) => p.provider === "anthropic" && p.billing === "subscription"),
    ).toEqual([]);
  });
});

/**
 * #18 final slice — provider-service anthropicSpec is API-key-only.
 *
 * provider-service.ts is the runtime-wired credential-resolution
 * registry (anthropic/openai-compat/copilot adapters call it at
 * request time). anthropicSpec.detectCredential used to fall through
 * 4 tiers: ① ANTHROPIC_API_KEY ② CLAUDE_CODE_OAUTH_TOKEN env (raw
 * token) ③ stored "Claude Max" OAuth ④ Claude-CLI presence.
 *
 * Per the May-2026 research: Anthropic fingerprint-blocks raw
 * subscription OAuth tokens in third-party tools; the ONLY sanctioned
 * subscription path is the official Claude Agent SDK bridge (shipped
 * d800509f, an explicit opt-in — a SEPARATE path, not this registry).
 * Tiers ②③④ are therefore prohibited/non-functional AND the silent
 * pattern the user rejected. This guard asserts they are gone:
 * anthropic resolves ONLY an explicit ANTHROPIC_API_KEY here; the
 * subscription story is the bridge, not raw-token resolution.
 */

import { describe, it, expect } from "vitest";
import { PROVIDER_SPECS } from "../../src/providers/provider-service.js";

const anthropic = PROVIDER_SPECS.find((s) => s.id === "anthropic");

function ctx(
  env: Record<string, string>,
  storedCredentials: Record<string, unknown> = {},
): never {
  return { env, storedCredentials } as never;
}

describe("provider-service anthropicSpec — API-key-only", () => {
  it("exists and declares ONLY the ANTHROPIC_API_KEY env key (no CLAUDE_CODE_OAUTH_TOKEN)", () => {
    expect(anthropic).toBeDefined();
    expect([...(anthropic?.envKeys ?? [])]).toEqual(["ANTHROPIC_API_KEY"]);
  });

  it("declares supportedMethods = ['apiKey'] only (oauth/cli/subscription not via this registry)", () => {
    expect([...(anthropic?.supportedMethods ?? [])]).toEqual(["apiKey"]);
  });

  it("resolves an explicit ANTHROPIC_API_KEY as method 'apiKey'", async () => {
    const cred = await anthropic!.detectCredential(ctx({ ANTHROPIC_API_KEY: "sk-ant-explicit" }));
    expect(cred).not.toBeNull();
    expect(cred?.method).toBe("apiKey");
    expect(cred?.token).toBe("sk-ant-explicit");
  });

  it("does NOT resolve a raw CLAUDE_CODE_OAUTH_TOKEN env (prohibited; superseded by the Agent SDK bridge)", async () => {
    const cred = await anthropic!.detectCredential(ctx({ CLAUDE_CODE_OAUTH_TOKEN: "oat01-peer" }));
    expect(cred).toBeNull();
  });

  it("does NOT resolve a stored 'Claude Max' OAuth credential (prohibited raw-token path)", async () => {
    const cred = await anthropic!.detectCredential(
      ctx({}, { anthropic: { method: "oauth", token: "stored-claude-max", label: "Claude Max" } }),
    );
    expect(cred).toBeNull();
  });

  it("with no explicit API key and no env, resolves nothing (bridge is the sub path, not this)", async () => {
    const cred = await anthropic!.detectCredential(ctx({}));
    expect(cred).toBeNull();
  });
});

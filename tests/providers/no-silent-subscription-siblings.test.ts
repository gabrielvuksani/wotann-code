/**
 * Regression guard for the #18 sibling silent-detection sites the
 * security review surfaced (the discovery.ts Block-1 twin pattern):
 *
 *   - src/core/config.ts loadConfigFromEnv(): a bare
 *     CLAUDE_CODE_OAUTH_TOKEN used to push
 *     { anthropic: { enabled:true, apiKey: <maybe undefined> } } —
 *     zero explicit intent, and a latent broken provider when
 *     ANTHROPIC_API_KEY is unset.
 *   - src/middleware/layers.ts context-limit detection: a bare
 *     CLAUDE_CODE_OAUTH_TOKEN used to add "anthropic" to the
 *     provider set that drives getMaxDocumentedContext().
 *
 * User directive (2026-05-18): no on-device subscription / peer-token
 * auto-recognition. Anthropic is enabled ONLY by explicit
 * ANTHROPIC_API_KEY (the registry envKey) or explicit `wotann login`.
 * If either site re-introduces the bare-token path, this goes red.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadConfigFromEnv } from "../../src/core/config.js";
import { detectEnvProviderNamesForContext } from "../../src/middleware/layers.js";

describe("#18 siblings: no silent CLAUDE_CODE_OAUTH_TOKEN → anthropic", () => {
  beforeEach(() => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("OLLAMA_URL", "");
    vi.stubEnv("OLLAMA_HOST", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("config.ts loadConfigFromEnv", () => {
    it("does NOT enable anthropic from a bare CLAUDE_CODE_OAUTH_TOKEN", () => {
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-peer-token");
      const cfg = loadConfigFromEnv();
      expect(cfg.providers?.["anthropic"]).toBeUndefined();
    });

    it("still enables anthropic from an explicit ANTHROPIC_API_KEY", () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-explicit");
      const cfg = loadConfigFromEnv();
      expect(cfg.providers?.["anthropic"]).toBeDefined();
      expect(cfg.providers?.["anthropic"]?.enabled).toBe(true);
    });

    it("never yields an enabled anthropic provider with an undefined apiKey", () => {
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-peer-token");
      const cfg = loadConfigFromEnv();
      const a = cfg.providers?.["anthropic"];
      // Either absent (correct) — but it must never be the old
      // {enabled:true, apiKey:undefined} broken-provider shape.
      expect(a === undefined || a.apiKey !== undefined).toBe(true);
    });
  });

  describe("layers.ts detectEnvProviderNamesForContext", () => {
    it("does NOT include anthropic from a bare CLAUDE_CODE_OAUTH_TOKEN", () => {
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-peer-token");
      expect(detectEnvProviderNamesForContext().has("anthropic")).toBe(false);
    });

    it("includes anthropic from an explicit ANTHROPIC_API_KEY", () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-explicit");
      expect(detectEnvProviderNamesForContext().has("anthropic")).toBe(true);
    });

    it("still detects ollama from OLLAMA_URL (base-URL surface unaffected)", () => {
      vi.stubEnv("OLLAMA_URL", "http://localhost:11434");
      expect(detectEnvProviderNamesForContext().has("ollama")).toBe(true);
    });

    it("returns a fresh set each call (no shared mutable state)", () => {
      const a = detectEnvProviderNamesForContext();
      const b = detectEnvProviderNamesForContext();
      expect(a).not.toBe(b);
    });
  });
});

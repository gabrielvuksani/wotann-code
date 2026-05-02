import { describe, it, expect } from "vitest";
import {
  validateConfig,
  resolveProvider,
  type LibreChatConfig,
} from "../../../src/orchestration/librechat-multi/config.js";

function baseConfig(): LibreChatConfig {
  return {
    providers: [
      {
        name: "anthropic",
        baseURL: "https://api.anthropic.com",
        apiKeyEnv: "ANTHROPIC_API_KEY",
        models: ["claude-sonnet", "claude-haiku"],
      },
      {
        name: "openai",
        baseURL: "https://api.openai.com",
        apiKeyEnv: "OPENAI_API_KEY",
        models: ["gpt-4"],
      },
    ],
    modelMap: {
      "claude-sonnet": "anthropic",
      "claude-haiku": "anthropic",
      "gpt-4": "openai",
    },
    presets: [
      {
        id: "p1",
        title: "Default",
        model: "claude-sonnet",
        systemPrompt: "You are helpful.",
        temperature: 0.7,
      },
    ],
  };
}

describe("librechat-multi/config", () => {
  it("accepts valid config", () => {
    const r = validateConfig(baseConfig());
    expect(r.ok).toBe(true);
  });

  it("flags duplicate provider name", () => {
    const c = baseConfig();
    const bad: LibreChatConfig = {
      ...c,
      providers: [
        ...c.providers,
        {
          name: "anthropic",
          baseURL: "https://x",
          apiKeyEnv: "K",
          models: [],
        },
      ],
    };
    expect(validateConfig(bad).ok).toBe(false);
  });

  it("flags invalid baseURL", () => {
    const c = baseConfig();
    const bad: LibreChatConfig = {
      ...c,
      providers: [
        {
          name: "x",
          baseURL: "not-a-url",
          apiKeyEnv: "K",
          models: ["m"],
        },
        ...c.providers,
      ],
      modelMap: { ...c.modelMap, m: "x" },
    };
    expect(validateConfig(bad).ok).toBe(false);
  });

  it("flags model in modelMap not in provider's models", () => {
    const c = baseConfig();
    const bad: LibreChatConfig = {
      ...c,
      modelMap: { ...c.modelMap, "ghost-model": "anthropic" },
    };
    expect(validateConfig(bad).ok).toBe(false);
  });

  it("flags out-of-range temperature", () => {
    const c = baseConfig();
    const bad: LibreChatConfig = {
      ...c,
      presets: [{ ...c.presets[0]!, temperature: 5 }],
    };
    expect(validateConfig(bad).ok).toBe(false);
  });

  it("resolveProvider returns null for unknown model", () => {
    expect(resolveProvider(baseConfig(), "nope")).toBeNull();
  });

  it("resolveProvider returns the right provider", () => {
    const p = resolveProvider(baseConfig(), "claude-sonnet");
    expect(p?.name).toBe("anthropic");
  });
});

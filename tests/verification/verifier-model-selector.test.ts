import { describe, expect, it } from "vitest";
import {
  pickVerifierModel,
  REASON_OVERRIDE,
  REASON_FALLBACK,
  REASON_TIER_DOWNGRADE,
  REASON_SAME_MODEL,
  REASON_ALREADY_CHEAP,
  REASON_NO_CHEAPER,
  type VerifierSelectorConfig,
} from "../../src/verification/verifier-model-selector.js";

describe("pickVerifierModel — bundled defaults (Aider editor_model pattern)", () => {
  it("anthropic + claude-opus-4-7 → claude-haiku-4-5 (tier-downgrade)", () => {
    const selection = pickVerifierModel("claude-opus-4-7", "anthropic");
    expect(selection.provider).toBe("anthropic");
    expect(selection.model).toBe("claude-haiku-4-5");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("openai + gpt-5.4 → gpt-5-nano (tier-downgrade)", () => {
    const selection = pickVerifierModel("gpt-5.4", "openai");
    expect(selection.provider).toBe("openai");
    expect(selection.model).toBe("gpt-5-nano");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("gemini + gemini-3-pro → gemini-3-flash-lite (tier-downgrade)", () => {
    const selection = pickVerifierModel("gemini-3-pro", "gemini");
    expect(selection.provider).toBe("gemini");
    expect(selection.model).toBe("gemini-3-flash-lite");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("codex + codex-large → codex-mini (tier-downgrade)", () => {
    const selection = pickVerifierModel("codex-large", "codex");
    expect(selection.provider).toBe("codex");
    expect(selection.model).toBe("codex-mini");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("copilot + claude-opus-via-copilot → gpt-5-nano (tier-downgrade)", () => {
    const selection = pickVerifierModel("claude-opus-via-copilot", "copilot");
    expect(selection.provider).toBe("copilot");
    expect(selection.model).toBe("gpt-5-nano");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("public-tier (free-cloud) → nemotron-3-super-free", () => {
    const selection = pickVerifierModel("deepseek-v4-flash-free", "public");
    expect(selection.provider).toBe("public");
    expect(selection.model).toBe("nemotron-3-super-free");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("openrouter route → anthropic/claude-haiku-4-5", () => {
    const selection = pickVerifierModel("anthropic/claude-opus-4-7", "openrouter");
    expect(selection.provider).toBe("openrouter");
    expect(selection.model).toBe("anthropic/claude-haiku-4-5");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });
});

describe("pickVerifierModel — same-model-fallback for local providers", () => {
  it("ollama: same-model regardless of bundled table", () => {
    const selection = pickVerifierModel("qwen-2.5-coder-32b", "ollama");
    expect(selection.provider).toBe("ollama");
    expect(selection.model).toBe("qwen-2.5-coder-32b");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });

  it("openai-compat: same-model (caller-managed endpoint, no downgrade ladder)", () => {
    const selection = pickVerifierModel("some-local-model", "openai-compat");
    expect(selection.model).toBe("some-local-model");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });

  it("llama-cpp: same-model", () => {
    const selection = pickVerifierModel("llama-3.3-70b", "llama-cpp");
    expect(selection.model).toBe("llama-3.3-70b");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });

  it("vllm: same-model", () => {
    const selection = pickVerifierModel("mistral-large", "vllm");
    expect(selection.model).toBe("mistral-large");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });
});

describe("pickVerifierModel — overrides win over bundled defaults", () => {
  it("exact {provider}:{mainModel} override beats bundled table", () => {
    const overrides = new Map<string, { provider: string; model: string }>([
      ["anthropic:claude-opus-4-7", { provider: "anthropic", model: "claude-sonnet-4-7" }],
    ]);
    const selection = pickVerifierModel("claude-opus-4-7", "anthropic", { overrides });
    expect(selection.provider).toBe("anthropic");
    expect(selection.model).toBe("claude-sonnet-4-7");
    expect(selection.reason).toBe(REASON_OVERRIDE);
  });

  it("override only fires on exact key match; unrelated main model still hits bundled table", () => {
    const overrides = new Map<string, { provider: string; model: string }>([
      ["anthropic:claude-opus-4-7", { provider: "anthropic", model: "claude-sonnet-4-7" }],
    ]);
    const selection = pickVerifierModel("claude-sonnet-4-5", "anthropic", { overrides });
    expect(selection.model).toBe("claude-haiku-4-5");
    expect(selection.reason).toBe(REASON_TIER_DOWNGRADE);
  });

  it("override can cross provider boundaries (user-pinned)", () => {
    const overrides = new Map<string, { provider: string; model: string }>([
      ["openai:gpt-5", { provider: "anthropic", model: "claude-haiku-4-5" }],
    ]);
    const selection = pickVerifierModel("gpt-5", "openai", { overrides });
    expect(selection.provider).toBe("anthropic");
    expect(selection.model).toBe("claude-haiku-4-5");
    expect(selection.reason).toBe(REASON_OVERRIDE);
  });
});

describe("pickVerifierModel — partial config (fallbacks only, no overrides)", () => {
  it("fallbacks-only config beats bundled table", () => {
    const config: VerifierSelectorConfig = {
      fallbacks: {
        anthropic: "claude-haiku-experimental",
      },
    };
    const selection = pickVerifierModel("claude-opus-4-7", "anthropic", config);
    expect(selection.model).toBe("claude-haiku-experimental");
    expect(selection.reason).toBe(REASON_FALLBACK);
  });

  it("fallback for a provider that has no bundled default still applies", () => {
    const config: VerifierSelectorConfig = {
      fallbacks: {
        bedrock: "anthropic.claude-haiku-via-bedrock",
      },
    };
    const selection = pickVerifierModel("anthropic.claude-opus-via-bedrock", "bedrock", config);
    expect(selection.provider).toBe("bedrock");
    expect(selection.model).toBe("anthropic.claude-haiku-via-bedrock");
    expect(selection.reason).toBe(REASON_FALLBACK);
  });

  it("fallback equal to mainModel collapses to same-model (honest)", () => {
    const config: VerifierSelectorConfig = {
      fallbacks: {
        anthropic: "claude-opus-4-7",
      },
    };
    const selection = pickVerifierModel("claude-opus-4-7", "anthropic", config);
    expect(selection.model).toBe("claude-opus-4-7");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });
});

describe("pickVerifierModel — unknown providers + already-cheap heuristic", () => {
  it("unknown provider + non-cheap main model → same model, reason no-cheaper-known", () => {
    const selection = pickVerifierModel("some-huge-model-v2", "obscure-provider");
    expect(selection.provider).toBe("obscure-provider");
    expect(selection.model).toBe("some-huge-model-v2");
    expect(selection.reason).toBe(REASON_NO_CHEAPER);
  });

  it("unknown provider + already-cheap main model → same model, reason already-cheap-tier", () => {
    const selection = pickVerifierModel("custom-haiku-7b", "obscure-provider");
    expect(selection.model).toBe("custom-haiku-7b");
    expect(selection.reason).toBe(REASON_ALREADY_CHEAP);
  });

  it("already-cheap main model (anthropic + claude-haiku-4-5) → same model", () => {
    const selection = pickVerifierModel("claude-haiku-4-5", "anthropic");
    // Bundled table maps anthropic→claude-haiku-4-5, so same-model wins.
    expect(selection.model).toBe("claude-haiku-4-5");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });

  it("nano-tier OpenAI model → no further downgrade when bundled = nano", () => {
    const selection = pickVerifierModel("gpt-5-nano", "openai");
    expect(selection.model).toBe("gpt-5-nano");
    expect(selection.reason).toBe(REASON_SAME_MODEL);
  });

  it("mini tier detected by heuristic when provider has no bundled entry", () => {
    const selection = pickVerifierModel("custom-mini-tier-32b", "novel-provider");
    expect(selection.reason).toBe(REASON_ALREADY_CHEAP);
  });

  it("flash tier detected by heuristic when provider has no bundled entry", () => {
    const selection = pickVerifierModel("alpha-flash-large", "novel-provider");
    expect(selection.reason).toBe(REASON_ALREADY_CHEAP);
  });
});

describe("pickVerifierModel — invariants", () => {
  it("reason field is always populated (non-empty string)", () => {
    const cases: Array<[string, string]> = [
      ["claude-opus-4-7", "anthropic"],
      ["gpt-5", "openai"],
      ["qwen-2.5", "ollama"],
      ["random-model", "obscure"],
      ["custom-haiku", "obscure"],
    ];
    for (const [model, provider] of cases) {
      const result = pickVerifierModel(model, provider);
      expect(result.reason).toBeTruthy();
      expect(typeof result.reason).toBe("string");
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });

  it("return value is frozen (QB#1 immutability)", () => {
    const selection = pickVerifierModel("claude-opus-4-7", "anthropic");
    expect(Object.isFrozen(selection)).toBe(true);
  });

  it("pure function — repeated calls produce identical selections", () => {
    const a = pickVerifierModel("claude-opus-4-7", "anthropic");
    const b = pickVerifierModel("claude-opus-4-7", "anthropic");
    expect(a).toEqual(b);
  });

  it("does not mutate the input overrides map", () => {
    const overrides = new Map<string, { provider: string; model: string }>([
      ["anthropic:claude-opus-4-7", { provider: "anthropic", model: "claude-sonnet-4-7" }],
    ]);
    const before = overrides.size;
    pickVerifierModel("claude-opus-4-7", "anthropic", { overrides });
    expect(overrides.size).toBe(before);
    expect(overrides.get("anthropic:claude-opus-4-7")).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-7",
    });
  });

  it("trims whitespace from inputs", () => {
    const selection = pickVerifierModel("  claude-opus-4-7  ", "  anthropic  ");
    expect(selection.provider).toBe("anthropic");
    expect(selection.model).toBe("claude-haiku-4-5");
  });

  it("empty inputs collapse to no-cheaper-known without throwing", () => {
    const selection = pickVerifierModel("", "");
    expect(selection.provider).toBe("");
    expect(selection.model).toBe("");
    expect(selection.reason).toBe(REASON_NO_CHEAPER);
  });
});

import { describe, expect, it } from "vitest";

import {
  classifySmartRoutingLane,
  resolveSmartRoute,
} from "../../src/providers/smart-routing.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";
import type { TaskDescriptor } from "../../src/core/types.js";
import { ModelRouter } from "../../src/providers/model-router.js";

const utilityTask: TaskDescriptor = {
  category: "utility",
  priority: "cost",
  requiresComputerUse: false,
  requiresVision: false,
  estimatedTokens: 500,
};

const reviewTask: TaskDescriptor = {
  category: "review",
  priority: "quality",
  requiresComputerUse: false,
  requiresVision: false,
  estimatedTokens: 8_000,
};

describe("smart routing", () => {
  it("treats caller-supplied task descriptors as authoritative", () => {
    expect(classifySmartRoutingLane({ task: utilityTask, prompt: "architect a system" })).toEqual({
      lane: "cheap",
      reason: "task descriptor category=utility priority=cost",
    });
    expect(classifySmartRoutingLane({ task: reviewTask, prompt: "format json" }).lane).toBe("strong");
  });

  it("does not override explicit provider/model selection", () => {
    const result = resolveSmartRoute({
      availableProviders: new Set(["gemini"]),
      explicitProvider: "gemini",
      explicitModel: "user-pinned-model",
      task: reviewTask,
    });

    expect(result.lane).toBe("explicit");
    expect(result.decision).toMatchObject({
      provider: "gemini",
      model: "user-pinned-model",
    });
  });

  it("routes arbitrary configured providers through provider defaults", () => {
    const result = resolveSmartRoute({
      availableProviders: new Set(["mistral"]),
      task: reviewTask,
    });

    expect(result.lane).toBe("strong");
    expect(result.decision.provider).toBe("mistral");
    expect(result.decision.model).toBe(PROVIDER_DEFAULTS["mistral"]?.oracleModel);
  });

  it("uses budget pressure to choose the cheap lane", () => {
    const result = resolveSmartRoute({
      availableProviders: new Set(["gemini"]),
      task: reviewTask,
      budget: { spentUsd: 9, limitUsd: 10 },
    });

    expect(result.lane).toBe("cheap");
    expect(result.decision.model).toBe(PROVIDER_DEFAULTS["gemini"]?.workerModel);
  });

  it("is available from the runtime model router", () => {
    const router = new ModelRouter({
      availableProviders: new Set(["mistral"]),
      ollamaModels: [],
    });
    const result = router.smartRoute({ task: reviewTask });

    expect(result.lane).toBe("strong");
    expect(result.decision.provider).toBe("mistral");
  });

  it("rejects an explicit local provider", () => {
    expect(() =>
      resolveSmartRoute({
        availableProviders: new Set(["ollama"]),
        explicitProvider: "ollama",
        task: utilityTask,
      }),
    ).toThrow('provider "ollama" is disabled');
  });

  it("does not synthesize a route from a local-only snapshot", () => {
    expect(() =>
      resolveSmartRoute({
        availableProviders: new Set(["ollama"]),
        task: utilityTask,
      }),
    ).toThrow("no healthy configured providers");
  });
});

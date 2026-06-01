import { describe, expect, it } from "vitest";

import { ProviderBrain } from "../../src/providers/provider-brain.js";

describe("ProviderBrain trust-layer policy", () => {
  it("rejects a forged local-only provider list", () => {
    const brain = new ProviderBrain();

    expect(() => brain.route("classify this", ["ollama"])).toThrow(/no available providers/);
  });

  it("omits anonymous and local providers from alternatives", () => {
    const brain = new ProviderBrain();
    const decision = brain.route("implement a feature", ["anthropic", "public", "ollama"]);

    expect(decision.provider).toBe("anthropic");
    expect(decision.alternatives).toEqual([]);
    expect(decision.fallbackChain).toEqual([]);
  });
});

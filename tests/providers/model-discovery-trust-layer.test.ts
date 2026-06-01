import { describe, expect, it } from "vitest";

import {
  discoverModelsForProvider,
  discoverModelsForProviderSync,
} from "../../src/providers/model-discovery.js";

describe("model discovery trust-layer policy", () => {
  it("rejects local providers before network access", async () => {
    await expect(
      discoverModelsForProvider({
        provider: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        fallback: ["forged-local"],
      }),
    ).rejects.toThrow(/disabled in the WOTANN trust layer/);
  });

  it("rejects anonymous provider aliases before cache lookup", () => {
    expect(() =>
      discoverModelsForProviderSync({
        provider: "public",
        fallback: ["anonymous-fallback"],
      }),
    ).toThrow(/disabled in the WOTANN trust layer/);
  });
});

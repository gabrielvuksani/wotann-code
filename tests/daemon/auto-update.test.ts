import { describe, expect, it, vi } from "vitest";

import {
  checkForUpdates,
  getRecommendedModels,
  pullModel,
} from "../../src/daemon/auto-update.js";

describe("disabled local-model auto-update compatibility surface", () => {
  it("does not recommend local models", () => {
    expect(getRecommendedModels()).toEqual([]);
  });

  it("does not probe model registries", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");

    await expect(checkForUpdates()).resolves.toEqual({ newModels: [], cached: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses local-model downloads without network access", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");

    await expect(pullModel("forged-local")).resolves.toEqual({
      success: false,
      error: "Local model downloads are disabled in the WOTANN trust layer.",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

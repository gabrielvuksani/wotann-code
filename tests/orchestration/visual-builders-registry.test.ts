import { describe, it, expect } from "vitest";
import {
  VISUAL_BUILDERS,
  VISUAL_BUILDER_IDS,
  findVisualBuilder,
  isRegisteredVisualBuilder,
  buildersByRuntime,
} from "../../src/orchestration/visual-builders/canonical-schema.js";

describe("visual-builders registry (round-63 merge)", () => {
  it("ships the 6 expected builders", () => {
    expect(VISUAL_BUILDERS.length).toBe(6);
    expect(VISUAL_BUILDER_IDS).toEqual([
      "conductor",
      "coze-flow",
      "dify",
      "flowise",
      "n8n",
      "sim",
    ]);
  });

  it("findVisualBuilder returns the matching entry", () => {
    const sim = findVisualBuilder("sim");
    expect(sim).not.toBeNull();
    expect(sim?.repoUrl).toBe("https://github.com/simstudioai/sim");
    expect(sim?.runtime).toBe("self-hosted");
  });

  it("findVisualBuilder returns null for unknown id", () => {
    expect(findVisualBuilder("nonexistent")).toBeNull();
  });

  it("isRegisteredVisualBuilder gates sourceBuilder validation", () => {
    expect(isRegisteredVisualBuilder("flowise")).toBe(true);
    expect(isRegisteredVisualBuilder("not-a-builder")).toBe(false);
  });

  it("buildersByRuntime filters cloud-only builders", () => {
    const cloud = buildersByRuntime("cloud");
    expect(cloud.length).toBe(1);
    expect(cloud[0]?.id).toBe("coze-flow");
  });

  it("every entry has the required fields", () => {
    for (const builder of VISUAL_BUILDERS) {
      expect(builder.id).toMatch(/^[a-z][a-z0-9-]+$/);
      expect(builder.repoUrl).toMatch(/^https:\/\/github\.com\//);
      expect(builder.licenseSpdx.length).toBeGreaterThan(0);
      expect(["self-hosted", "cloud", "embedded"]).toContain(builder.runtime);
    }
  });
});

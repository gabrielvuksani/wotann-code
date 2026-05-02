import { describe, it, expect } from "vitest";
import {
  VISUAL_BUILDERS,
  VISUAL_BUILDER_COUNT,
  findVisualBuilder,
  buildersByRuntime,
} from "../../../src/intelligence/curated-catalogs/visual-builders.js";

describe("visual-builders catalog", () => {
  it("ships at least 6 entries", () => {
    expect(VISUAL_BUILDER_COUNT).toBeGreaterThanOrEqual(6);
  });

  it("includes sim, flowise, n8n, conductor", () => {
    const ids = VISUAL_BUILDERS.map((b) => b.id);
    expect(ids).toContain("sim");
    expect(ids).toContain("flowise");
    expect(ids).toContain("n8n");
    expect(ids).toContain("conductor");
  });

  it("findVisualBuilder works", () => {
    expect(findVisualBuilder("sim")?.schemaSlug).toBe("sim-graph");
    expect(findVisualBuilder("nope")).toBeNull();
  });

  it("buildersByRuntime filters", () => {
    expect(buildersByRuntime("self-hosted").length).toBeGreaterThan(0);
    expect(buildersByRuntime("cloud").length).toBeGreaterThanOrEqual(1);
  });
});

import { describe, it, expect } from "vitest";
import {
  KNOWLEDGE_PLATFORMS,
  KNOWLEDGE_PLATFORM_COUNT,
  findKnowledgePlatform,
  platformsByKind,
} from "../../../src/intelligence/curated-catalogs/knowledge-platforms.js";

describe("knowledge-platforms catalog", () => {
  it("ships at least 10 entries", () => {
    expect(KNOWLEDGE_PLATFORM_COUNT).toBeGreaterThanOrEqual(10);
  });

  it("includes deeptutor, mermaid, prompts-chat, agents-md, ml-intern", () => {
    const ids = KNOWLEDGE_PLATFORMS.map((p) => p.id);
    expect(ids).toContain("deeptutor");
    expect(ids).toContain("mermaid");
    expect(ids).toContain("prompts-chat");
    expect(ids).toContain("agents-md");
    expect(ids).toContain("ml-intern");
  });

  it("findKnowledgePlatform works", () => {
    expect(findKnowledgePlatform("deeptutor")?.kind).toBe("tutor");
    expect(findKnowledgePlatform("not-real")).toBeNull();
  });

  it("platformsByKind groups", () => {
    expect(platformsByKind("tutor").length).toBeGreaterThan(0);
    expect(platformsByKind("apps-catalog").length).toBeGreaterThan(0);
    expect(platformsByKind("design-system").length).toBeGreaterThanOrEqual(1);
  });
});

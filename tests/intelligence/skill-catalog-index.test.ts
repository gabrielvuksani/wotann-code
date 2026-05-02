import { describe, it, expect } from "vitest";
import {
  SKILL_CATALOG,
  SKILL_CATALOG_COUNT,
  findCatalogEntryById,
  catalogByCategory,
  listCatalogCategories,
  searchCatalog,
} from "../../src/intelligence/skill-catalog-index.js";

describe("skill-catalog-index", () => {
  it("ships at least 10 curated entries", () => {
    expect(SKILL_CATALOG_COUNT).toBeGreaterThanOrEqual(10);
    expect(SKILL_CATALOG).toHaveLength(SKILL_CATALOG_COUNT);
  });

  it("every entry has the required fields and a github URL", () => {
    for (const entry of SKILL_CATALOG) {
      expect(entry.id).toMatch(/^[a-z0-9-]+$/);
      expect(entry.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(entry.url.startsWith("https://github.com/")).toBe(true);
      expect(entry.description.length).toBeGreaterThan(20);
      expect(entry.category).toBeTruthy();
    }
  });

  it("entry ids are unique", () => {
    const ids = SKILL_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("entry repos are unique", () => {
    const repos = SKILL_CATALOG.map((e) => e.repo);
    expect(new Set(repos).size).toBe(repos.length);
  });

  it("findCatalogEntryById returns the entry when present", () => {
    const entry = findCatalogEntryById("anthropic-skills");
    expect(entry).not.toBeNull();
    expect(entry?.repo).toBe("anthropics/skills");
  });

  it("findCatalogEntryById returns null for unknown id", () => {
    expect(findCatalogEntryById("nope-xxx-not-real")).toBeNull();
  });

  it("catalogByCategory filters correctly", () => {
    const evalsTelem = catalogByCategory("telemetry-evals");
    expect(evalsTelem.length).toBeGreaterThanOrEqual(2);
    for (const e of evalsTelem) expect(e.category).toBe("telemetry-evals");
  });

  it("listCatalogCategories returns sorted distinct categories", () => {
    const cats = listCatalogCategories();
    expect(cats.length).toBeGreaterThan(1);
    const sorted = [...cats].sort();
    expect(cats).toEqual(sorted);
  });

  it("searchCatalog finds entries by description substring", () => {
    const results = searchCatalog("eval");
    expect(results.length).toBeGreaterThan(0);
    expect(
      results.some(
        (r) => r.id === "promptfoo" || r.id === "ragaai-catalyst",
      ),
    ).toBe(true);
  });

  it("searchCatalog returns nothing for empty query", () => {
    expect(searchCatalog("")).toEqual([]);
  });

  it("searchCatalog respects the limit", () => {
    const r = searchCatalog("skill", 2);
    expect(r.length).toBeLessThanOrEqual(2);
  });

  it("includes the four required catalog repos", () => {
    const ids = SKILL_CATALOG.map((e) => e.id);
    expect(ids).toContain("voltagent-awesome-agent-skills");
    expect(ids).toContain("anthropic-skills");
    expect(ids).toContain("promptfoo");
    expect(ids).toContain("ragaai-catalyst");
  });
});

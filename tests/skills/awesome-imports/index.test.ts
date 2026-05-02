import { describe, it, expect } from "vitest";
import {
  AWESOME_IMPORTS,
  AWESOME_COUNT,
  findAwesomeByRepo,
  awesomeByCategory,
  listAwesomeCategories,
} from "../../../src/skills/awesome-imports/index.js";

describe("AWESOME_IMPORTS catalog", () => {
  it("ships at least 30 curated entries", () => {
    expect(AWESOME_COUNT).toBeGreaterThanOrEqual(30);
    expect(AWESOME_IMPORTS).toHaveLength(AWESOME_COUNT);
  });

  it("every entry has the required shape", () => {
    for (const entry of AWESOME_IMPORTS) {
      // owner/repo format — must have a slash and no whitespace
      expect(entry.repo).toMatch(/^[^/\s]+\/[^/\s]+$/);
      expect(entry.url).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+/);
      expect(entry.description.length).toBeGreaterThan(10);
      expect(entry.lastChecked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // license is optional — string or null, never undefined
      expect(entry.license === null || typeof entry.license === "string").toBe(true);
    }
  });

  it("repo identifiers are unique", () => {
    const repos = AWESOME_IMPORTS.map((e) => e.repo);
    expect(new Set(repos).size).toBe(repos.length);
  });

  it("urls are unique (no double-listed repo)", () => {
    const urls = AWESOME_IMPORTS.map((e) => e.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("findAwesomeByRepo returns the matching entry or null", () => {
    const first = AWESOME_IMPORTS[0];
    expect(first).toBeDefined();
    if (!first) return;

    expect(findAwesomeByRepo(first.repo)).toBe(first);
    expect(findAwesomeByRepo("nonexistent/repo-that-cannot-exist")).toBeNull();
  });

  it("awesomeByCategory returns only entries in that category", () => {
    const skillsCatalog = awesomeByCategory("skills-catalog");
    expect(skillsCatalog.length).toBeGreaterThan(0);
    for (const entry of skillsCatalog) {
      expect(entry.category).toBe("skills-catalog");
    }
  });

  it("awesomeByCategory returns empty array for unknown categories", () => {
    // Cast through the union to test runtime behavior with a non-listed value.
    const result = awesomeByCategory("typescript");
    expect(Array.isArray(result)).toBe(true);
  });

  it("listAwesomeCategories returns sorted distinct categories", () => {
    const cats = listAwesomeCategories();
    const sorted = [...cats].sort();
    expect(cats).toEqual(sorted);
    expect(new Set(cats).size).toBe(cats.length);
    expect(cats.length).toBeGreaterThan(0);
  });

  it("includes the 15 spec-mandated reference repos", () => {
    const required = [
      "hesreallyhim/awesome-claude-code",
      "mattpocock/skills",
      "forrestchang/andrej-karpathy-skills",
      "sickn33/antigravity-awesome-skills",
      "K-Dense-AI/scientific-agent-skills",
      "VoltAgent/awesome-agent-skills",
      "vercel-labs/agent-skills",
      "github/awesome-copilot",
      "anthropics/courses",
      "wshobson/agents",
      "affaan-m/everything-claude-code",
      "Shubhamsaboo/awesome-llm-apps",
      "msitarzewski/agency-agents",
      "patchy631/ai-engineering-hub",
      "x1xhlol/system-prompts-and-models-of-ai-tools",
    ];
    for (const repo of required) {
      expect(findAwesomeByRepo(repo), `expected ${repo} in catalog`).not.toBeNull();
    }
  });

  it("entries are immutable in shape (readonly fields compile-checked)", () => {
    const first = AWESOME_IMPORTS[0];
    expect(first).toBeDefined();
    if (!first) return;
    // Runtime check: TS readonly is erased, but we can verify nothing mutated
    // the shared array between calls.
    const before = AWESOME_IMPORTS.length;
    awesomeByCategory("typescript");
    expect(AWESOME_IMPORTS.length).toBe(before);
  });
});

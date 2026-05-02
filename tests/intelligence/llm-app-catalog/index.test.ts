import { describe, it, expect } from "vitest";
import {
  LLM_APPS,
  searchApps,
  appsByCategory,
} from "../../../src/intelligence/llm-app-catalog/index.js";

describe("llm-app-catalog", () => {
  it("contains at least 30 entries", () => {
    expect(LLM_APPS.length).toBeGreaterThanOrEqual(30);
  });

  it("every entry has a valid GitHub URL", () => {
    for (const a of LLM_APPS) {
      expect(a.repoUrl.startsWith("https://github.com/")).toBe(true);
    }
  });

  it("entries are unique by name", () => {
    const seen = new Set<string>();
    for (const a of LLM_APPS) {
      expect(seen.has(a.name)).toBe(false);
      seen.add(a.name);
    }
  });

  it("searchApps finds by name (case-insensitive)", () => {
    const r = searchApps("librechat");
    expect(r.length).toBeGreaterThan(0);
    expect(r[0]?.name).toBe("LibreChat");
  });

  it("searchApps returns [] on empty query — honest stub", () => {
    expect(searchApps("")).toEqual([]);
  });

  it("searchApps finds by tag", () => {
    const r = searchApps("ollama");
    expect(r.length).toBeGreaterThan(0);
  });

  it("appsByCategory returns only matching", () => {
    const rags = appsByCategory("rag");
    expect(rags.length).toBeGreaterThan(0);
    for (const a of rags) {
      expect(a.category).toBe("rag");
    }
  });
});

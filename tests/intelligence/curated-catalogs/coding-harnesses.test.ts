import { describe, it, expect } from "vitest";
import {
  CODING_HARNESSES,
  CODING_HARNESS_COUNT,
  findHarness,
  harnessesByLanguage,
} from "../../../src/intelligence/curated-catalogs/coding-harnesses.js";

describe("coding-harnesses catalog", () => {
  it("ships at least 12 entries", () => {
    expect(CODING_HARNESS_COUNT).toBeGreaterThanOrEqual(12);
    expect(CODING_HARNESSES).toHaveLength(CODING_HARNESS_COUNT);
  });

  it("every entry has required fields", () => {
    for (const h of CODING_HARNESSES) {
      expect(h.id).toMatch(/^[a-z0-9-]+$/);
      expect(h.repoUrl).toMatch(/^https:\/\/github\.com\//);
      expect(h.novelPattern.length).toBeGreaterThan(10);
      expect(h.licenseSpdx.length).toBeGreaterThan(0);
      expect(h.transport.length).toBeGreaterThan(0);
    }
  });

  it("ids are unique", () => {
    const ids = CODING_HARNESSES.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("findHarness resolves a known id and returns null for unknown", () => {
    expect(findHarness("jcode")?.language).toBe("rust");
    expect(findHarness("does-not-exist")).toBeNull();
  });

  it("harnessesByLanguage filters", () => {
    const ts = harnessesByLanguage("typescript");
    expect(ts.length).toBeGreaterThan(0);
    for (const h of ts) expect(h.language).toBe("typescript");
    expect(harnessesByLanguage("swift")).toEqual([]);
  });
});

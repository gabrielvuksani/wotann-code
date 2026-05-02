import { describe, it, expect } from "vitest";
import {
  EXTENDED_PATTERNS,
  scorePatterns,
  selectPattern,
} from "../../../src/intelligence/genai-agents/extended-patterns.js";

describe("genai-agents/extended-patterns", () => {
  it("catalog has at least 6 patterns", () => {
    expect(EXTENDED_PATTERNS.length).toBeGreaterThanOrEqual(6);
  });

  it("every pattern has required fields", () => {
    for (const p of EXTENDED_PATTERNS) {
      expect(p.name.length).toBeGreaterThan(0);
      expect(p.description.length).toBeGreaterThan(0);
      expect(p.when.length).toBeGreaterThan(0);
      expect(p.references.length).toBeGreaterThan(0);
    }
  });

  it("scorePatterns returns sorted descending", () => {
    const r = scorePatterns("self critique against principle compliance");
    expect(r.length).toBeGreaterThan(0);
    for (let i = 1; i < r.length; i++) {
      const prev = r[i - 1];
      const cur = r[i];
      if (prev !== undefined && cur !== undefined) {
        expect(prev.score >= cur.score).toBe(true);
      }
    }
  });

  it("selectPattern returns null on no signal — honest stub", () => {
    expect(selectPattern("xyz totally unrelated banana")).toBeNull();
  });

  it("selectPattern picks the highest scorer", () => {
    const p = selectPattern("entity rich dense summary compression");
    expect(p).not.toBeNull();
    expect(p?.name).toBe("Chain-of-Density");
  });

  it("scorePatterns returns [] on empty input", () => {
    expect(scorePatterns("")).toEqual([]);
  });

  it("constitution case scores highest for Constitutional AI", () => {
    const p = selectPattern("safety review and policy check with self critique");
    expect(p?.name).toBe("Constitutional AI");
  });
});

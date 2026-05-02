import { describe, it, expect } from "vitest";
import {
  AGENT_PATTERNS,
  AGENT_PATTERN_COUNT,
  findPatternByName,
  patternsByKind,
  listPatternKinds,
} from "../../../src/intelligence/agent-patterns/catalog.js";

describe("AGENT_PATTERNS catalog", () => {
  it("ships at least 12 patterns", () => {
    expect(AGENT_PATTERN_COUNT).toBeGreaterThanOrEqual(12);
    expect(AGENT_PATTERNS).toHaveLength(AGENT_PATTERN_COUNT);
  });

  it("every pattern has the required shape", () => {
    for (const pattern of AGENT_PATTERNS) {
      expect(pattern.name).toMatch(/^[A-Za-z][A-Za-z0-9-]*$/);
      expect(pattern.description.length).toBeGreaterThan(20);
      expect(pattern.structure.length).toBeGreaterThan(20);
      expect(pattern.when.length).toBeGreaterThanOrEqual(3);
      expect(pattern.references.length).toBeGreaterThanOrEqual(1);
      expect(pattern.kind).toBeTruthy();
    }
  });

  it("pattern names are unique", () => {
    const names = AGENT_PATTERNS.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("includes the canonical reasoning patterns", () => {
    const names = AGENT_PATTERNS.map((p) => p.name.toLowerCase());
    const required = [
      "react",
      "plan-and-execute",
      "reflexion",
      "tree-of-thought",
      "graph-of-thought",
      "critic-refine",
      "self-consistency",
      "chain-of-verification",
      "multi-agent-debate",
      "generator-critic",
    ];
    for (const r of required) {
      expect(names, `expected ${r} in catalog`).toContain(r);
    }
  });

  it("findPatternByName is case-insensitive and returns null on miss", () => {
    expect(findPatternByName("ReAct")).not.toBeNull();
    expect(findPatternByName("react")).not.toBeNull();
    expect(findPatternByName("REACT")).not.toBeNull();
    expect(findPatternByName("nonexistent-pattern-xyz")).toBeNull();
  });

  it("patternsByKind returns only patterns of that kind", () => {
    const branching = patternsByKind("branching");
    expect(branching.length).toBeGreaterThan(0);
    for (const p of branching) {
      expect(p.kind).toBe("branching");
    }
  });

  it("listPatternKinds returns sorted distinct kinds", () => {
    const kinds = listPatternKinds();
    const sorted = [...kinds].sort();
    expect(kinds).toEqual(sorted);
    expect(new Set(kinds).size).toBe(kinds.length);
    // Every catalogued pattern's kind appears in listPatternKinds()
    for (const pattern of AGENT_PATTERNS) {
      expect(kinds).toContain(pattern.kind);
    }
  });

  it("references have title and url", () => {
    for (const pattern of AGENT_PATTERNS) {
      for (const ref of pattern.references) {
        expect(ref.title.length).toBeGreaterThan(5);
        expect(ref.url).toMatch(/^https?:\/\//);
      }
    }
  });
});

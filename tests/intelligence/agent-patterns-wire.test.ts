/**
 * Wire test #8: pattern-mapper consumers in catalog.ts.
 *
 * Verifies the catalog.ts public API re-exports the mapper constants
 * and that the new convenience functions (defaultTopPatterns,
 * defaultTopPatternsStrict) consume PATTERN_SUGGESTION_DEFAULT_LIMIT
 * correctly. Without this wire, pattern-mapper.ts is a zombie — defined
 * but unreachable from the catalog entry point.
 *
 * QB #6 — strict variant returns [] for no-match (honest stub).
 * QB #7 — pure functions; same input -> same output.
 */
import { describe, it, expect } from "vitest";
import {
  AGENT_PATTERNS,
  PATTERN_SUGGESTION_DEFAULT_LIMIT,
  PATTERN_SUGGESTION_MAX_LIMIT,
  suggestPatterns,
  suggestPatternsWithFallback,
  defaultTopPatterns,
  defaultTopPatternsStrict,
} from "../../src/intelligence/agent-patterns/catalog.js";

describe("catalog.ts wires pattern-mapper constants", () => {
  it("re-exports PATTERN_SUGGESTION_DEFAULT_LIMIT as 3", () => {
    expect(PATTERN_SUGGESTION_DEFAULT_LIMIT).toBe(3);
  });

  it("re-exports PATTERN_SUGGESTION_MAX_LIMIT matching catalog size", () => {
    expect(PATTERN_SUGGESTION_MAX_LIMIT).toBe(AGENT_PATTERNS.length);
  });

  it("re-exports suggestPatterns and suggestPatternsWithFallback", () => {
    expect(typeof suggestPatterns).toBe("function");
    expect(typeof suggestPatternsWithFallback).toBe("function");
  });
});

describe("defaultTopPatterns (catalog-level consumer)", () => {
  it("returns suggestions capped at PATTERN_SUGGESTION_DEFAULT_LIMIT", async () => {
    const r = await defaultTopPatterns(
      "tool use api call shell command external lookup search the web read a file",
    );
    expect(r.length).toBeGreaterThan(0);
    expect(r.length).toBeLessThanOrEqual(PATTERN_SUGGESTION_DEFAULT_LIMIT);
  });

  it("falls back to ReAct when no signal matches", async () => {
    const r = await defaultTopPatterns("xxxqqqzzz unrelated nonsense gibberish");
    expect(r.length).toBe(1);
    expect(r[0]?.pattern.name).toBe("ReAct");
    expect(r[0]?.score).toBe(0);
  });

  it("each suggestion carries rationale and matchedSignals", async () => {
    const r = await defaultTopPatterns("complex puzzle with many possible paths");
    for (const s of r) {
      expect(typeof s.rationale).toBe("string");
      expect(s.rationale.length).toBeGreaterThan(10);
      expect(Array.isArray(s.matchedSignals)).toBe(true);
    }
  });

  it("is pure — same input produces same output", async () => {
    const a = await defaultTopPatterns("tool use external lookup api call");
    const b = await defaultTopPatterns("tool use external lookup api call");
    expect(a.map((s) => s.pattern.name)).toEqual(b.map((s) => s.pattern.name));
    expect(a.map((s) => s.score)).toEqual(b.map((s) => s.score));
  });
});

describe("defaultTopPatternsStrict (no fallback)", () => {
  it("returns [] when no signal matches (honest stub, QB #6)", async () => {
    const r = await defaultTopPatternsStrict("xxxqqqzzz unrelated nonsense gibberish");
    expect(r).toEqual([]);
  });

  it("returns scored suggestions when signals match", async () => {
    const r = await defaultTopPatternsStrict(
      "fact check before answering, reduce hallucination, verify grounded",
    );
    expect(r.length).toBeGreaterThan(0);
    expect(r.length).toBeLessThanOrEqual(PATTERN_SUGGESTION_DEFAULT_LIMIT);
    for (const s of r) {
      expect(s.score).toBeGreaterThan(0);
    }
  });
});

/**
 * Wire #11 verification — GenAI extended-patterns merged into the
 * agent-patterns catalog via patterns-extended.ts.
 */
describe("patterns-extended.ts wires GenAI EXTENDED_PATTERNS", () => {
  it("catalog includes GenAI patterns (Skeleton-of-Thought, RAFT, ...)", () => {
    const names = AGENT_PATTERNS.map((p) => p.name);
    // Names normalised by `normaliseName`: spaces → hyphens.
    expect(names).toContain("Skeleton-of-Thought");
    expect(names).toContain("Constitutional-AI"); // "Constitutional AI" → "Constitutional-AI"
    expect(names).toContain("RAFT");
    expect(names).toContain("Self-Refine");
    expect(names).toContain("Chain-of-Density");
    expect(names).toContain("GraphRAG");
  });

  it("translated patterns keep all required AgentPattern fields", () => {
    const skeleton = AGENT_PATTERNS.find((p) => p.name === "Skeleton-of-Thought");
    expect(skeleton).toBeDefined();
    if (!skeleton) return;
    expect(skeleton.kind).toBe("branching");
    expect(skeleton.description.length).toBeGreaterThan(20);
    expect(skeleton.when.length).toBeGreaterThanOrEqual(3);
    expect(skeleton.references.length).toBeGreaterThanOrEqual(1);
  });

  it("translates ExtendedPatternKind → AgentPatternKind correctly", () => {
    const byName = new Map(AGENT_PATTERNS.map((p) => [p.name, p]));
    expect(byName.get("Skeleton-of-Thought")?.kind).toBe("branching");
    expect(byName.get("Constitutional-AI")?.kind).toBe("verification");
    expect(byName.get("RAFT")?.kind).toBe("single-shot");
    expect(byName.get("Self-Refine")?.kind).toBe("iterative");
    expect(byName.get("Chain-of-Density")?.kind).toBe("iterative");
    expect(byName.get("GraphRAG")?.kind).toBe("single-shot");
  });

  it("de-duplicates by name (no double entries)", () => {
    const names = AGENT_PATTERNS.map((p) => p.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it("catalog count grew by 6 (the GenAI additions)", () => {
    // 6 core + 6 native extended + 6 GenAI = 18 patterns.
    expect(AGENT_PATTERNS.length).toBeGreaterThanOrEqual(18);
  });
});

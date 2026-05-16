/**
 * evidence-accumulator tests.
 *
 * Covers append + lookup, ranking, clear, weight defaults, sort order,
 * and input validation.
 */
import { describe, it, expect } from "vitest";
import {
  EvidenceAccumulator,
  DEFAULT_EVIDENCE_WEIGHT,
} from "../../src/learning/evidence-accumulator.js";

describe("EvidenceAccumulator — basic append + lookup", () => {
  it("appends and retrieves a single entry", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("the sky is blue", "rayleigh.pdf");
    const got = acc.evidenceFor("the sky is blue");
    expect(got).toHaveLength(1);
    expect(got[0]?.source).toBe("rayleigh.pdf");
    expect(got[0]?.weight).toBe(DEFAULT_EVIDENCE_WEIGHT);
  });

  it("returns empty for unknown claim", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("a", "src");
    expect(acc.evidenceFor("b")).toEqual([]);
  });

  it("uses default weight 1.0 when not specified", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("claim", "src");
    expect(acc.evidenceFor("claim")[0]?.weight).toBe(1.0);
  });

  it("honors explicit weight", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("claim", "src", 0.5);
    expect(acc.evidenceFor("claim")[0]?.weight).toBe(0.5);
  });
});

describe("EvidenceAccumulator — multiple sources per claim", () => {
  it("preserves all evidence for one claim", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("claim", "src-a", 1.0);
    acc.appendEvidence("claim", "src-b", 0.5);
    acc.appendEvidence("claim", "src-c", 0.7);
    const got = acc.evidenceFor("claim");
    expect(got).toHaveLength(3);
  });

  it("sorts by weight DESC", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "low", 0.1);
    acc.appendEvidence("c", "high", 1.0);
    acc.appendEvidence("c", "mid", 0.5);
    const got = acc.evidenceFor("c");
    expect(got[0]?.source).toBe("high");
    expect(got[1]?.source).toBe("mid");
    expect(got[2]?.source).toBe("low");
  });

  it("honors limit parameter", () => {
    const acc = new EvidenceAccumulator();
    for (let i = 0; i < 10; i++) {
      acc.appendEvidence("claim", `src-${i}`, 1.0 - i * 0.05);
    }
    const got = acc.evidenceFor("claim", 3);
    expect(got).toHaveLength(3);
  });

  it("default limit returns up to 20 entries", () => {
    const acc = new EvidenceAccumulator();
    for (let i = 0; i < 25; i++) {
      acc.appendEvidence("claim", `src-${i}`, 0.5);
    }
    expect(acc.evidenceFor("claim")).toHaveLength(20);
  });
});

describe("EvidenceAccumulator — ranked sources", () => {
  it("aggregates total weight per source across claims", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("claim-1", "alpha", 0.5);
    acc.appendEvidence("claim-2", "alpha", 0.5);
    acc.appendEvidence("claim-1", "beta", 1.0);
    const ranked = acc.rankedSources();
    expect(ranked).toHaveLength(2);
    // beta has 1.0 total, alpha has 1.0 total — sort is stable but order
    // may tie. Verify both totals are 1.0.
    const totals = new Map<string, number>(ranked.map((p) => [p[0], p[1]]));
    expect(totals.get("alpha")).toBeCloseTo(1.0, 5);
    expect(totals.get("beta")).toBeCloseTo(1.0, 5);
  });

  it("ranks sources by weight DESC", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "weak", 0.1);
    acc.appendEvidence("c", "strong", 0.9);
    const ranked = acc.rankedSources();
    expect(ranked[0]?.[0]).toBe("strong");
    expect(ranked[1]?.[0]).toBe("weak");
  });

  it("returns empty when accumulator is empty", () => {
    const acc = new EvidenceAccumulator();
    expect(acc.rankedSources()).toEqual([]);
  });
});

describe("EvidenceAccumulator — clear", () => {
  it("removes all entries", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c1", "src", 1.0);
    acc.appendEvidence("c2", "src", 0.5);
    expect(acc.size()).toBe(2);
    acc.clear();
    expect(acc.size()).toBe(0);
    expect(acc.claimCount()).toBe(0);
    expect(acc.evidenceFor("c1")).toEqual([]);
  });
});

describe("EvidenceAccumulator — input validation", () => {
  it("throws TypeError on empty claim", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("", "src")).toThrow(TypeError);
  });

  it("throws TypeError on whitespace-only claim", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("   ", "src")).toThrow(TypeError);
  });

  it("throws TypeError on empty source", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("c", "")).toThrow(TypeError);
  });

  it("throws RangeError on negative weight", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("c", "src", -0.1)).toThrow(RangeError);
  });

  it("throws RangeError on weight > 1.0", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("c", "src", 1.5)).toThrow(RangeError);
  });

  it("accepts weight = 0", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("c", "src", 0)).not.toThrow();
  });

  it("accepts weight = 1.0", () => {
    const acc = new EvidenceAccumulator();
    expect(() => acc.appendEvidence("c", "src", 1.0)).not.toThrow();
  });

  it("throws RangeError on negative limit", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "src");
    expect(() => acc.evidenceFor("c", -1)).toThrow(RangeError);
  });
});

describe("EvidenceAccumulator — invariants", () => {
  it("per-instance state (two accumulators are independent)", () => {
    const a = new EvidenceAccumulator();
    const b = new EvidenceAccumulator();
    a.appendEvidence("c", "src");
    expect(b.size()).toBe(0);
    expect(a.size()).toBe(1);
  });

  it("returned arrays are frozen", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "src");
    expect(Object.isFrozen(acc.evidenceFor("c"))).toBe(true);
    expect(Object.isFrozen(acc.rankedSources())).toBe(true);
  });

  it("entries are frozen", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "src", 0.7);
    const e = acc.evidenceFor("c")[0];
    expect(Object.isFrozen(e)).toBe(true);
  });

  it("timestamp is ISO-8601", () => {
    const acc = new EvidenceAccumulator();
    acc.appendEvidence("c", "src");
    const ts = acc.evidenceFor("c")[0]?.timestamp ?? "";
    // ISO-8601 produced by Date#toISOString matches /YYYY-MM-DDTHH:MM:SS\.\d+Z/
    expect(ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });
});

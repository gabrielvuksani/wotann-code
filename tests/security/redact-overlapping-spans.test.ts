/**
 * Tests for mergeOverlappingSpans / applyMergedSpans (opensre bug fix port).
 *
 * Coverage:
 *   - Disjoint spans pass through.
 *   - Partial overlaps merge.
 *   - Fully-nested spans collapse to the outer span.
 *   - Identical spans collapse to one.
 *   - Adjacent spans (b.start === a.end) merge.
 *   - applyMergedSpans verifies disjoint contract.
 *   - Real-world bug case: wider match isn't lost when narrower one came first.
 */

import { describe, it, expect } from "vitest";
import {
  mergeOverlappingSpans,
  applyMergedSpans,
  type RedactSpan,
} from "../../src/security/redact-overlapping-spans.js";

describe("mergeOverlappingSpans — basic cases", () => {
  it("returns [] for an empty input", () => {
    expect(mergeOverlappingSpans([])).toEqual([]);
  });

  it("returns the singleton untouched", () => {
    const span: RedactSpan = { start: 1, end: 5, replacement: "X" };
    expect(mergeOverlappingSpans([span])).toEqual([span]);
  });

  it("preserves disjoint spans, sorted by start", () => {
    const a: RedactSpan = { start: 10, end: 15, replacement: "A" };
    const b: RedactSpan = { start: 0, end: 4, replacement: "B" };
    const out = mergeOverlappingSpans([a, b]);
    expect(out).toHaveLength(2);
    expect(out[0]!.start).toBe(0);
    expect(out[1]!.start).toBe(10);
  });
});

describe("mergeOverlappingSpans — overlap shapes", () => {
  it("merges partially overlapping spans (extends end)", () => {
    const out = mergeOverlappingSpans([
      { start: 0, end: 5, replacement: "A" },
      { start: 3, end: 8, replacement: "B" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.start).toBe(0);
    expect(out[0]!.end).toBe(8);
  });

  it("collapses fully nested spans to the outer span", () => {
    // Outer first
    const out1 = mergeOverlappingSpans([
      { start: 0, end: 10, replacement: "OUTER" },
      { start: 2, end: 5, replacement: "INNER" },
    ]);
    expect(out1).toHaveLength(1);
    expect(out1[0]!.end).toBe(10);
    expect(out1[0]!.replacement).toBe("OUTER");

    // Inner first (input order shouldn't matter — the bug being fixed!)
    const out2 = mergeOverlappingSpans([
      { start: 2, end: 5, replacement: "INNER" },
      { start: 0, end: 10, replacement: "OUTER" },
    ]);
    expect(out2).toHaveLength(1);
    expect(out2[0]!.end).toBe(10);
    expect(out2[0]!.replacement).toBe("OUTER");
  });

  it("collapses identical spans to one", () => {
    const out = mergeOverlappingSpans([
      { start: 0, end: 5, replacement: "A" },
      { start: 0, end: 5, replacement: "B", priority: 1 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.start).toBe(0);
    expect(out[0]!.end).toBe(5);
    // higher-priority replacement wins
    expect(out[0]!.replacement).toBe("B");
  });

  it("merges adjacent spans (b.start === a.end)", () => {
    const out = mergeOverlappingSpans([
      { start: 0, end: 3, replacement: "AAA" },
      { start: 3, end: 6, replacement: "BBB" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.end).toBe(6);
  });
});

describe("mergeOverlappingSpans — replacement choice", () => {
  it("higher priority wins on overlap", () => {
    const out = mergeOverlappingSpans([
      { start: 0, end: 5, replacement: "low", priority: 0 },
      { start: 2, end: 7, replacement: "HIGH", priority: 5 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.replacement).toBe("HIGH");
  });

  it("longer original wins when priorities tie", () => {
    const out = mergeOverlappingSpans([
      { start: 0, end: 3, replacement: "short" },
      { start: 0, end: 10, replacement: "LONG" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.replacement).toBe("LONG");
  });
});

describe("applyMergedSpans", () => {
  it("rebuilds the redacted string from disjoint spans", () => {
    // "hello world!" → mask "world" with [W]
    const text = "hello world!";
    const merged = mergeOverlappingSpans([
      { start: 6, end: 11, replacement: "[W]" },
    ]);
    expect(applyMergedSpans(text, merged)).toBe("hello [W]!");
  });

  it("applies multiple disjoint spans correctly", () => {
    const text = "alice@example.com and bob@example.org";
    const merged = mergeOverlappingSpans([
      { start: 0, end: 17, replacement: "[E1]" }, // alice@example.com
      { start: 22, end: 37, replacement: "[E2]" }, // bob@example.org
    ]);
    expect(applyMergedSpans(text, merged)).toBe("[E1] and [E2]");
  });

  it("throws when given non-disjoint spans (contract violation)", () => {
    expect(() =>
      applyMergedSpans("abcdef", [
        { start: 0, end: 3, replacement: "X" },
        { start: 2, end: 5, replacement: "Y" },
      ]),
    ).toThrow(/not disjoint/);
  });

  it("real-world bug: nested-then-wider does not lose the wider span", () => {
    // The opensre bug: an inner email match is found AND a wider auth_url
    // match wraps it. The descending-sort + slice loop dropped the wider
    // match. With merge, the wider replacement wins and is the only one
    // applied.
    const text = 'token=alice@example.com&secret=ZZZ';
    const spans: RedactSpan[] = [
      // inner email
      { start: 6, end: 23, replacement: "[EMAIL]", priority: 1 },
      // wider auth url match (covers token=…&secret=ZZZ)
      { start: 0, end: 34, replacement: "[AUTH_URL]", priority: 2 },
    ];
    const merged = mergeOverlappingSpans(spans);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.replacement).toBe("[AUTH_URL]");
    expect(applyMergedSpans(text, merged)).toBe("[AUTH_URL]");
  });
});

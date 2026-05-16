/**
 * karpathy-principles tests.
 *
 * Verifies each gate branch: high-leverage taskKind, fileCount threshold,
 * lineCount threshold, and the "trivial" no-trigger case. Also verifies
 * the principles array is the canonical four and that the returned
 * object is frozen.
 */
import { describe, it, expect } from "vitest";
import {
  injectKarpathyPreamble,
  KARPATHY_FILE_COUNT_THRESHOLD,
  KARPATHY_LINE_COUNT_THRESHOLD,
  type KarpathyContext,
  type KarpathyTaskKind,
} from "../../src/intelligence/karpathy-principles.js";

describe("injectKarpathyPreamble — taskKind triggers", () => {
  it("fires for refactor", () => {
    const r = injectKarpathyPreamble({ taskKind: "refactor", fileCount: 1 });
    expect(r.applies).toBe(true);
    expect(r.reason).toContain("refactor");
  });

  it("fires for api-design", () => {
    const r = injectKarpathyPreamble({ taskKind: "api-design", fileCount: 1 });
    expect(r.applies).toBe(true);
    expect(r.reason).toContain("api-design");
  });

  it("fires for architecture", () => {
    const r = injectKarpathyPreamble({ taskKind: "architecture", fileCount: 1 });
    expect(r.applies).toBe(true);
    expect(r.reason).toContain("architecture");
  });
});

describe("injectKarpathyPreamble — fileCount trigger", () => {
  it(`fires when fileCount >= ${KARPATHY_FILE_COUNT_THRESHOLD}`, () => {
    const r = injectKarpathyPreamble({ taskKind: "bugfix", fileCount: KARPATHY_FILE_COUNT_THRESHOLD });
    expect(r.applies).toBe(true);
    expect(r.reason).toContain("fileCount");
  });

  it("fires for fileCount well above threshold", () => {
    const r = injectKarpathyPreamble({ taskKind: "feature", fileCount: 100 });
    expect(r.applies).toBe(true);
  });

  it(`does NOT fire for fileCount=${KARPATHY_FILE_COUNT_THRESHOLD - 1} bugfix`, () => {
    const r = injectKarpathyPreamble({ taskKind: "bugfix", fileCount: KARPATHY_FILE_COUNT_THRESHOLD - 1 });
    expect(r.applies).toBe(false);
  });
});

describe("injectKarpathyPreamble — lineCount trigger", () => {
  it(`fires when lineCount > ${KARPATHY_LINE_COUNT_THRESHOLD}`, () => {
    const r = injectKarpathyPreamble({
      taskKind: "bugfix",
      fileCount: 1,
      lineCount: KARPATHY_LINE_COUNT_THRESHOLD + 1,
    });
    expect(r.applies).toBe(true);
    expect(r.reason).toContain("lineCount");
  });

  it(`does NOT fire when lineCount === ${KARPATHY_LINE_COUNT_THRESHOLD} (strict >)`, () => {
    const r = injectKarpathyPreamble({
      taskKind: "bugfix",
      fileCount: 1,
      lineCount: KARPATHY_LINE_COUNT_THRESHOLD,
    });
    expect(r.applies).toBe(false);
  });
});

describe("injectKarpathyPreamble — no-trigger cases", () => {
  it("returns applies=false for trivial bugfix", () => {
    const r = injectKarpathyPreamble({ taskKind: "bugfix", fileCount: 1, lineCount: 5 });
    expect(r.applies).toBe(false);
    expect(r.reason).toBeDefined();
    expect(r.reason).toMatch(/trivial/i);
  });

  it("returns applies=false for other-kind small touch", () => {
    const r = injectKarpathyPreamble({ taskKind: "other", fileCount: 1 });
    expect(r.applies).toBe(false);
  });

  it("returns applies=false for research single-file", () => {
    const r = injectKarpathyPreamble({ taskKind: "research", fileCount: 1 });
    expect(r.applies).toBe(false);
  });
});

describe("injectKarpathyPreamble — invariants", () => {
  it("always returns the 4 principles in stable order", () => {
    const r = injectKarpathyPreamble({ taskKind: "refactor", fileCount: 1 });
    expect(r.principles).toHaveLength(4);
    expect(r.principles[0]).toContain("Think-Before-Coding");
    expect(r.principles[1]).toContain("Simplicity-First");
    expect(r.principles[2]).toContain("Surgical-Changes");
    expect(r.principles[3]).toContain("Goal-Driven-Execution");
  });

  it("returns the principles even when applies=false (advice not enforcement)", () => {
    const r = injectKarpathyPreamble({ taskKind: "bugfix", fileCount: 1 });
    expect(r.applies).toBe(false);
    expect(r.principles).toHaveLength(4);
  });

  it("freezes the result so callers cannot mutate", () => {
    const r = injectKarpathyPreamble({ taskKind: "refactor", fileCount: 1 });
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.principles)).toBe(true);
  });

  it("rejects invalid context with applies=false", () => {
    const bad: KarpathyContext = { taskKind: "feature", fileCount: -1 };
    const r = injectKarpathyPreamble(bad);
    expect(r.applies).toBe(false);
    expect(r.reason).toMatch(/invalid/i);
  });

  it("rejects NaN fileCount", () => {
    const r = injectKarpathyPreamble({ taskKind: "feature", fileCount: Number.NaN });
    expect(r.applies).toBe(false);
    expect(r.reason).toMatch(/invalid/i);
  });

  it("rejects negative lineCount", () => {
    const r = injectKarpathyPreamble({ taskKind: "feature", fileCount: 1, lineCount: -50 });
    expect(r.applies).toBe(false);
    expect(r.reason).toMatch(/invalid/i);
  });
});

describe("injectKarpathyPreamble — coverage of all KarpathyTaskKind variants", () => {
  const kinds: readonly KarpathyTaskKind[] = [
    "refactor",
    "api-design",
    "architecture",
    "bugfix",
    "feature",
    "research",
    "other",
  ];
  for (const k of kinds) {
    it(`handles taskKind=${k} without throwing`, () => {
      expect(() => injectKarpathyPreamble({ taskKind: k, fileCount: 1 })).not.toThrow();
    });
  }
});

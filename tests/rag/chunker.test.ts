/**
 * Tests for chunker.
 *
 * Coverage:
 *  1. fixed: respects size + overlap; full text covered.
 *  2. sentence: splits on terminal punctuation; packs to budget.
 *  3. paragraph: splits on blank lines.
 *  4. semantic: splits on markdown headings.
 *  5. hierarchical: parent-child relationships wired.
 *  6. empty input → empty output.
 *  7. dispatch helper hits each kind.
 */

import { describe, expect, it } from "vitest";

import {
  chunk,
  chunkFixed,
  chunkHierarchical,
  chunkParagraph,
  chunkSemantic,
  chunkSentence,
} from "../../src/rag/chunker.js";

describe("chunker", () => {
  it("fixed chunker respects size + overlap", () => {
    const text = "a".repeat(120);
    const out = chunkFixed(text, { size: 50, overlap: 10 });
    // step = 40, expect chunks at 0,40,80,120(end)
    expect(out.length).toBe(3);
    expect(out[0]?.start).toBe(0);
    expect(out[0]?.end).toBe(50);
    expect(out[1]?.start).toBe(40);
    expect(out[2]?.end).toBe(120);
    for (const c of out) {
      expect(c.kind).toBe("fixed");
      expect(c.text.length).toBeLessThanOrEqual(50);
    }
  });

  it("sentence chunker packs to budget", () => {
    const text = "Hello world. This is two. And three? Yes!";
    const out = chunkSentence(text, { size: 30 });
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) {
      expect(c.kind).toBe("sentence");
      expect(c.text.length).toBeLessThanOrEqual(60);
    }
    // Concatenating chunk texts should round-trip every sentence
    const all = out.map((c) => c.text).join(" ");
    expect(all).toContain("Hello world.");
    expect(all).toContain("Yes!");
  });

  it("paragraph chunker splits on blank lines", () => {
    const text = "first para\n\nsecond para line one\nline two\n\nthird para";
    // Force per-paragraph chunks by setting size below the joined length.
    const out = chunkParagraph(text, { size: 25 });
    expect(out.length).toBe(3);
    expect(out[0]?.text).toContain("first para");
    expect(out[1]?.text).toContain("second para");
    expect(out[2]?.text).toContain("third para");
  });

  it("semantic chunker splits on markdown headings", () => {
    const text = "# Title\nintro\n## Sub\nsub body\n### Deep\ndeep body";
    // Force per-section chunks.
    const out = chunkSemantic(text, { size: 20 });
    expect(out.length).toBe(3);
    expect(out[0]?.text.startsWith("# Title")).toBe(true);
    expect(out[1]?.text.startsWith("## Sub")).toBe(true);
    expect(out[2]?.text.startsWith("### Deep")).toBe(true);
  });

  it("hierarchical chunker emits sections + paragraph children with parent links", () => {
    const text = "# S1\np1a\n\np1b\n# S2\np2a";
    const out = chunkHierarchical(text, { size: 1000 });
    // 2 section nodes + at least 2 paragraph children = >= 4
    expect(out.length).toBeGreaterThanOrEqual(4);
    const parents = out.filter((c) => c.parent === undefined);
    const children = out.filter((c) => c.parent !== undefined);
    expect(parents.length).toBe(2);
    expect(children.length).toBeGreaterThanOrEqual(2);
    for (const child of children) {
      expect(child.parent).toBeDefined();
      const parent = out[child.parent ?? -1];
      expect(parent?.kind).toBe("hierarchical");
      expect(parent?.parent).toBeUndefined();
    }
  });

  it("empty input → empty output for every strategy", () => {
    expect(chunkFixed("")).toEqual([]);
    expect(chunkSentence("")).toEqual([]);
    expect(chunkParagraph("")).toEqual([]);
    expect(chunkSemantic("")).toEqual([]);
    expect(chunkHierarchical("")).toEqual([]);
  });

  it("dispatch helper routes by kind", () => {
    const text = "# H\nbody one. body two.";
    const f = chunk(text, "fixed", { size: 8 });
    const s = chunk(text, "sentence");
    const p = chunk(text, "paragraph");
    const sem = chunk(text, "semantic");
    const h = chunk(text, "hierarchical");
    expect(f.length).toBeGreaterThan(0);
    expect(s.every((c) => c.kind === "sentence")).toBe(true);
    expect(p.every((c) => c.kind === "paragraph")).toBe(true);
    expect(sem.every((c) => c.kind === "semantic")).toBe(true);
    expect(h.every((c) => c.kind === "hierarchical")).toBe(true);
  });
});

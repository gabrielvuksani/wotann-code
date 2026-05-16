/**
 * rtk-tool-result-compression tests.
 *
 * Verifies short input passes unchanged, long input gets compressed with
 * the head+tail+marker pattern, exact-boundary input is handled, and the
 * counter fields match the actual char counts.
 */
import { describe, it, expect } from "vitest";
import {
  rtkCompress,
  RTK_CHARS_PER_TOKEN,
  type RtkOptions,
} from "../../src/intelligence/rtk-tool-result-compression.js";

describe("rtkCompress — short input pass-through", () => {
  it("returns input unchanged when shorter than budget", () => {
    const input = "hello world";
    const r = rtkCompress(input, { maxTokens: 100 });
    expect(r.wasCompressed).toBe(false);
    expect(r.compressed).toBe(input);
    expect(r.originalChars).toBe(input.length);
    expect(r.compressedChars).toBe(input.length);
    expect(r.omittedChars).toBe(0);
  });

  it("returns empty input unchanged", () => {
    const r = rtkCompress("", { maxTokens: 10 });
    expect(r.wasCompressed).toBe(false);
    expect(r.compressed).toBe("");
    expect(r.originalChars).toBe(0);
  });
});

describe("rtkCompress — boundary cases", () => {
  it("returns unchanged when length === maxTokens * RTK_CHARS_PER_TOKEN", () => {
    const len = 5 * RTK_CHARS_PER_TOKEN; // 20 chars
    const input = "x".repeat(len);
    const r = rtkCompress(input, { maxTokens: 5 });
    expect(r.wasCompressed).toBe(false);
    expect(r.compressed.length).toBe(len);
  });

  it("compresses when length > maxTokens * RTK_CHARS_PER_TOKEN", () => {
    const len = 5 * RTK_CHARS_PER_TOKEN + 1; // 21 chars
    const input = "x".repeat(len);
    const r = rtkCompress(input, { maxTokens: 5, headChars: 4, tailChars: 2 });
    expect(r.wasCompressed).toBe(true);
    expect(r.originalChars).toBe(len);
    expect(r.omittedChars).toBe(len - 4 - 2);
  });
});

describe("rtkCompress — head+tail+marker layout", () => {
  it("retains exactly headChars + tailChars + marker chars", () => {
    const input = "A".repeat(800) + "B".repeat(1000) + "C".repeat(400);
    const r = rtkCompress(input, { maxTokens: 100, headChars: 800, tailChars: 400 });
    expect(r.wasCompressed).toBe(true);
    expect(r.compressed.startsWith("A".repeat(800))).toBe(true);
    expect(r.compressed.endsWith("C".repeat(400))).toBe(true);
    expect(r.compressed).toContain("chars omitted");
    expect(r.omittedChars).toBe(1000);
  });

  it("annotates the elision marker with the omitted char count", () => {
    const input = "x".repeat(5000);
    const r = rtkCompress(input, { maxTokens: 100, headChars: 100, tailChars: 100 });
    expect(r.wasCompressed).toBe(true);
    expect(r.compressed).toContain(`[... ${5000 - 100 - 100} chars omitted ...]`);
  });

  it("compressed output is shorter than original", () => {
    const input = "x".repeat(10_000);
    const r = rtkCompress(input, { maxTokens: 100, headChars: 200, tailChars: 100 });
    expect(r.compressedChars).toBeLessThan(r.originalChars);
  });
});

describe("rtkCompress — defaults", () => {
  it("uses default headChars=800 and tailChars=400 when not specified", () => {
    const input = "x".repeat(2000);
    const r = rtkCompress(input, { maxTokens: 100 });
    expect(r.wasCompressed).toBe(true);
    expect(r.omittedChars).toBe(2000 - 800 - 400);
  });
});

describe("rtkCompress — degenerate cases", () => {
  it("does not over-compress when head + tail >= originalChars", () => {
    const input = "x".repeat(500);
    // head + tail = 800 + 400 = 1200 > 500 — fall through to no-op
    const r = rtkCompress(input, { maxTokens: 1, headChars: 800, tailChars: 400 });
    expect(r.wasCompressed).toBe(false);
    expect(r.compressed).toBe(input);
    expect(r.omittedChars).toBe(0);
  });
});

describe("rtkCompress — input validation", () => {
  it("throws TypeError on non-string input", () => {
    expect(() => rtkCompress(123 as unknown as string, { maxTokens: 10 })).toThrow(TypeError);
  });

  it("throws RangeError on negative maxTokens", () => {
    expect(() => rtkCompress("x", { maxTokens: -1 })).toThrow(RangeError);
  });

  it("throws RangeError on NaN maxTokens", () => {
    expect(() => rtkCompress("x", { maxTokens: Number.NaN })).toThrow(RangeError);
  });

  it("throws RangeError on negative headChars", () => {
    expect(() => rtkCompress("x", { maxTokens: 10, headChars: -1 })).toThrow(RangeError);
  });

  it("throws RangeError on negative tailChars", () => {
    expect(() => rtkCompress("x", { maxTokens: 10, tailChars: -1 })).toThrow(RangeError);
  });
});

describe("rtkCompress — invariants", () => {
  it("freezes the result", () => {
    const r = rtkCompress("x".repeat(5000), { maxTokens: 100 });
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("compressedChars matches compressed.length", () => {
    const r = rtkCompress("x".repeat(5000), { maxTokens: 100, headChars: 800, tailChars: 400 });
    expect(r.compressedChars).toBe(r.compressed.length);
  });

  it("originalChars matches input.length", () => {
    const input = "hello world from rtk";
    const r = rtkCompress(input, { maxTokens: 100 });
    expect(r.originalChars).toBe(input.length);
  });

  it("typed RtkOptions signature works at compile time", () => {
    const opts: RtkOptions = { maxTokens: 100, headChars: 50, tailChars: 25 };
    expect(() => rtkCompress("test", opts)).not.toThrow();
  });
});

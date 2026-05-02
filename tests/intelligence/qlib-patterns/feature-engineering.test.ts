import { describe, it, expect } from "vitest";
import {
  rollingMean,
  rollingStd,
  rollingMin,
  rollingMax,
  lag,
  diff,
  pctChange,
  zScore,
} from "../../../src/intelligence/qlib-patterns/feature-engineering.js";

describe("qlib-patterns/feature-engineering", () => {
  it("rollingMean: basic case", () => {
    const r = rollingMean([1, 2, 3, 4], 2);
    expect(r).toEqual([null, 1.5, 2.5, 3.5]);
  });

  it("rollingMean: empty input -> empty output", () => {
    expect(rollingMean([], 3)).toEqual([]);
  });

  it("rollingStd: constant series -> 0 after window", () => {
    const r = rollingStd([5, 5, 5, 5], 2);
    expect(r[1]).toBe(0);
    expect(r[3]).toBe(0);
  });

  it("rollingMin / rollingMax basic", () => {
    expect(rollingMin([3, 1, 2, 0], 2)).toEqual([null, 1, 1, 0]);
    expect(rollingMax([3, 1, 2, 0], 2)).toEqual([null, 3, 2, 2]);
  });

  it("lag: shift by k", () => {
    expect(lag([10, 20, 30], 1)).toEqual([null, 10, 20]);
  });

  it("diff: first-difference", () => {
    expect(diff([10, 12, 9])).toEqual([null, 2, -3]);
  });

  it("pctChange: handles zero divisor as null", () => {
    expect(pctChange([0, 1])).toEqual([null, null]);
    expect(pctChange([10, 12])).toEqual([null, 0.2]);
  });

  it("zScore: constant series -> all zeros", () => {
    expect(zScore([7, 7, 7])).toEqual([0, 0, 0]);
  });

  it("rejects non-finite values", () => {
    expect(() => rollingMean([1, NaN, 3], 2)).toThrow();
    expect(() => zScore([1, Infinity])).toThrow();
  });

  it("rejects bad window", () => {
    expect(() => rollingMean([1, 2], 0)).toThrow();
    expect(() => rollingMean([1, 2], 1.5)).toThrow();
  });

  it("zScore: known mean=2 std=sqrt(2/3) check via centering", () => {
    const r = zScore([1, 2, 3]);
    // values should sum to 0 (centered)
    const sum = r.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum)).toBeLessThan(1e-9);
  });
});

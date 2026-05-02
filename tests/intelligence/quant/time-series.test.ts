/**
 * time-series tests — pure-function analyzer surface.
 */

import { describe, it, expect } from "vitest";
import {
  makeSeries,
  stats,
  movingAverage,
  findAnomalies,
  linearTrend,
  type Sample,
} from "../../../src/intelligence/quant/time-series.js";

function mk(values: readonly number[]): Sample[] {
  return values.map((v, i) => ({ t: 1_000 + i * 1_000, v }));
}

describe("makeSeries validation", () => {
  it("rejects empty name", () => {
    expect(() => makeSeries("", mk([1, 2]))).toThrow(/non-empty/);
  });
  it("rejects NaN value", () => {
    expect(() => makeSeries("x", [{ t: 0, v: NaN }])).toThrow(/finite/);
  });
  it("rejects out-of-order timestamps", () => {
    expect(() =>
      makeSeries("x", [
        { t: 10, v: 1 },
        { t: 5, v: 2 },
      ]),
    ).toThrow(/non-decreasing/);
  });
  it("accepts empty series", () => {
    const s = makeSeries("empty", []);
    expect(s.samples).toHaveLength(0);
    expect(s.name).toBe("empty");
  });
  it("freezes the result so mutation throws", () => {
    const s = makeSeries("frozen", mk([1, 2, 3]));
    expect(() => {
      // @ts-expect-error testing frozen-ness at runtime
      s.samples.push({ t: 0, v: 0 });
    }).toThrow();
  });
});

describe("stats", () => {
  it("empty series → defined=false", () => {
    const s = stats(makeSeries("x", []));
    expect(s.defined).toBe(false);
    expect(s.count).toBe(0);
  });
  it("single point", () => {
    const s = stats(makeSeries("x", mk([42])));
    expect(s.mean).toBe(42);
    expect(s.stddev).toBe(0);
    expect(s.min).toBe(42);
    expect(s.max).toBe(42);
    expect(s.defined).toBe(true);
  });
  it("computes mean/stddev/min/max for a uniform sequence", () => {
    // values 1..5, mean=3, popVar=2, stddev=√2
    const s = stats(makeSeries("x", mk([1, 2, 3, 4, 5])));
    expect(s.mean).toBeCloseTo(3, 10);
    expect(s.stddev).toBeCloseTo(Math.sqrt(2), 10);
    expect(s.min).toBe(1);
    expect(s.max).toBe(5);
  });
});

describe("movingAverage", () => {
  it("rejects window <= 0", () => {
    expect(() => movingAverage(makeSeries("x", mk([1])), 0)).toThrow(/positive integer/);
  });
  it("empty input → empty output, named correctly", () => {
    const out = movingAverage(makeSeries("x", []), 3);
    expect(out.samples).toHaveLength(0);
    expect(out.name).toBe("x.ma3");
  });
  it("window=1 is identity", () => {
    const input = makeSeries("x", mk([3, 1, 4, 1, 5]));
    const out = movingAverage(input, 1);
    expect(out.samples.map((s) => s.v)).toEqual([3, 1, 4, 1, 5]);
  });
  it("window=3 over 1..5 → [1, 1.5, 2, 3, 4]", () => {
    const input = makeSeries("x", mk([1, 2, 3, 4, 5]));
    const out = movingAverage(input, 3);
    expect(out.samples.map((s) => s.v)).toEqual([1, 1.5, 2, 3, 4]);
  });
});

describe("findAnomalies", () => {
  it("constant series → no anomalies", () => {
    expect(findAnomalies(makeSeries("flat", mk([7, 7, 7, 7])))).toHaveLength(0);
  });
  it("flags an obvious outlier at threshold 2", () => {
    const input = makeSeries("x", mk([1, 1, 1, 1, 1, 1, 1, 1, 1, 100]));
    const found = findAnomalies(input, 2);
    expect(found).toHaveLength(1);
    const first = found[0];
    if (!first) throw new Error("expected one anomaly");
    expect(first.index).toBe(9);
    expect(first.sample.v).toBe(100);
    expect(first.zScore).toBeGreaterThan(2);
  });
  it("rejects threshold <= 0", () => {
    expect(() => findAnomalies(makeSeries("x", mk([1, 2])), 0)).toThrow(/> 0/);
  });
});

describe("linearTrend", () => {
  it("empty / single-point → defined=false", () => {
    expect(linearTrend(makeSeries("x", [])).defined).toBe(false);
    expect(linearTrend(makeSeries("x", mk([5]))).defined).toBe(false);
  });
  it("perfect line: v = 2*i + 1, recovered slope ≈ 2/1000ms", () => {
    // t spacing = 1000ms → slope per ms = 2/1000
    const input = makeSeries(
      "x",
      [0, 1, 2, 3, 4].map((i) => ({ t: 1_000 + i * 1_000, v: 2 * i + 1 })),
    );
    const tr = linearTrend(input);
    expect(tr.defined).toBe(true);
    expect(tr.slope).toBeCloseTo(2 / 1_000, 10);
    expect(tr.r2).toBeCloseTo(1, 10);
  });
  it("constant-v series → r2=1, slope=0", () => {
    const input = makeSeries("x", mk([5, 5, 5, 5]));
    const tr = linearTrend(input);
    expect(tr.slope).toBe(0);
    expect(tr.r2).toBe(1);
  });
});

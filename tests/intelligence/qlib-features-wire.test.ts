/**
 * Wire test #13: feature-engineering Score/Mean extractors in time-series.ts.
 *
 * Verifies that the time-series.ts module exposes feature extractors
 * (extractMeanFeature, extractZScoreFeature, extractFeatures) that
 * delegate to qlib-patterns/feature-engineering.ts. Without this wire,
 * feature-engineering.ts is a zombie — defined but unused.
 *
 * QB #6 — empty series → empty values array (honest stub, no fake zeros).
 * QB #7 — pure functions; per-call state.
 */
import { describe, it, expect } from "vitest";
import {
  makeSeries,
  extractMeanFeature,
  extractZScoreFeature,
  extractFeatures,
} from "../../src/intelligence/quant/time-series.js";

describe("time-series.ts wires feature-engineering", () => {
  it("extractMeanFeature delegates to qlib rollingMean", () => {
    const series = makeSeries(
      "tokens",
      [1, 2, 3, 4].map((v, i) => ({ t: i, v })),
    );
    const col = extractMeanFeature(series, 2);
    expect(col.name).toBe("tokens.mean2");
    expect(col.values).toEqual([null, 1.5, 2.5, 3.5]);
  });

  it("extractMeanFeature: empty series → empty values, count=0", () => {
    const series = makeSeries("empty", []);
    const col = extractMeanFeature(series, 3);
    expect(col.values).toEqual([]);
    expect(col.name).toBe("empty.mean3");
  });

  it("extractZScoreFeature delegates to qlib zScore", () => {
    // Symmetric series centered at 5 → z-score is symmetric.
    const series = makeSeries(
      "latency",
      [4, 5, 6].map((v, i) => ({ t: i, v })),
    );
    const col = extractZScoreFeature(series);
    expect(col.name).toBe("latency.zscore");
    expect(col.values).toHaveLength(3);
    // Mean = 5, std = sqrt(2/3); z[0] = -1/sqrt(2/3); z[1] = 0; z[2] = +1/sqrt(2/3)
    expect(col.values[1]).toBeCloseTo(0, 9);
    const v0 = col.values[0];
    const v2 = col.values[2];
    expect(typeof v0).toBe("number");
    expect(typeof v2).toBe("number");
    if (typeof v0 === "number" && typeof v2 === "number") {
      expect(v0).toBeCloseTo(-v2, 9);
    }
  });

  it("extractZScoreFeature: constant series → all zeros (QB #6 honest stub)", () => {
    const series = makeSeries(
      "constant",
      [7, 7, 7].map((v, i) => ({ t: i, v })),
    );
    const col = extractZScoreFeature(series);
    expect(col.values).toEqual([0, 0, 0]);
  });

  it("extractZScoreFeature: empty series → empty values", () => {
    const series = makeSeries("empty", []);
    const col = extractZScoreFeature(series);
    expect(col.values).toEqual([]);
  });

  it("extractFeatures bundles both extractors", () => {
    const series = makeSeries(
      "tokens",
      [1, 2, 3, 4].map((v, i) => ({ t: i, v })),
    );
    const bundle = extractFeatures(series, 2);
    expect(bundle.source).toBe("tokens");
    expect(bundle.count).toBe(4);
    expect(bundle.features).toHaveLength(2);
    const names = bundle.features.map((f) => f.name);
    expect(names).toContain("tokens.mean2");
    expect(names).toContain("tokens.zscore");
  });

  it("extractFeatures: empty series → bundle preserves structure (QB #6)", () => {
    const series = makeSeries("empty", []);
    const bundle = extractFeatures(series);
    expect(bundle.source).toBe("empty");
    expect(bundle.count).toBe(0);
    expect(bundle.features).toHaveLength(2);
    for (const col of bundle.features) {
      expect(col.values).toEqual([]);
    }
  });

  it("extracted columns are frozen (immutable, QB #7)", () => {
    const series = makeSeries(
      "x",
      [1, 2, 3].map((v, i) => ({ t: i, v })),
    );
    const col = extractMeanFeature(series, 2);
    expect(Object.isFrozen(col)).toBe(true);
    expect(Object.isFrozen(col.values)).toBe(true);
  });

  it("extractFeatures bundle is frozen", () => {
    const series = makeSeries("x", [{ t: 0, v: 1 }]);
    const bundle = extractFeatures(series);
    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.features)).toBe(true);
  });

  it("pure — same input produces same output", () => {
    const series = makeSeries(
      "x",
      [10, 20, 30, 40].map((v, i) => ({ t: i, v })),
    );
    const a = extractMeanFeature(series, 2);
    const b = extractMeanFeature(series, 2);
    expect(a.values).toEqual(b.values);
  });

  it("default window matches DEFAULT_MA_WINDOW (3)", () => {
    const series = makeSeries(
      "x",
      [1, 2, 3, 4, 5].map((v, i) => ({ t: i, v })),
    );
    const bundle = extractFeatures(series);
    const meanCol = bundle.features.find((f) => f.name.includes("mean"));
    expect(meanCol).toBeDefined();
    expect(meanCol?.name).toBe("x.mean3");
  });
});

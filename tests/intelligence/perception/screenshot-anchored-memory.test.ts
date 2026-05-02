/**
 * Tests for src/intelligence/perception/screenshot-anchored-memory.ts.
 *
 * Verifies geometric primitives + immutable index ops.
 */
import { describe, expect, it } from "vitest";
import {
  dropScreenshot,
  emptyIndex,
  indexSize,
  lookupPoint,
  lookupRegion,
  pointInRect,
  recordObservation,
  rectIoU,
  rectsIntersect,
} from "../../../src/intelligence/perception/screenshot-anchored-memory.js";

describe("screenshot-anchored-memory", () => {
  it("rectsIntersect handles overlap, abut, and disjoint", () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    const b = { x: 5, y: 5, w: 10, h: 10 };
    const c = { x: 100, y: 100, w: 10, h: 10 };
    const d = { x: 10, y: 0, w: 5, h: 5 }; // touches edge — non-overlap
    expect(rectsIntersect(a, b)).toBe(true);
    expect(rectsIntersect(a, c)).toBe(false);
    expect(rectsIntersect(a, d)).toBe(false);
    expect(rectsIntersect({ x: 0, y: 0, w: 0, h: 0 }, b)).toBe(false);
  });

  it("rectIoU returns 0 for disjoint, ~0.14 for half-overlap unit squares", () => {
    expect(rectIoU({ x: 0, y: 0, w: 1, h: 1 }, { x: 5, y: 5, w: 1, h: 1 })).toBe(0);
    const iou = rectIoU({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 });
    // intersection = 25, union = 175 → 25/175 ≈ 0.142857
    expect(iou).toBeCloseTo(25 / 175, 5);
  });

  it("pointInRect handles boundary correctly (right/bottom exclusive)", () => {
    const r = { x: 0, y: 0, w: 10, h: 10 };
    expect(pointInRect(0, 0, r)).toBe(true);
    expect(pointInRect(9, 9, r)).toBe(true);
    expect(pointInRect(10, 5, r)).toBe(false);
    expect(pointInRect(-1, 0, r)).toBe(false);
  });

  it("recordObservation never mutates the prior index", () => {
    const i0 = emptyIndex();
    const i1 = recordObservation(i0, {
      id: "o1",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 5, h: 5 },
      note: "click",
      timestamp: 1,
    });
    expect(indexSize(i0)).toBe(0);
    expect(indexSize(i1)).toBe(1);
  });

  it("lookupRegion returns overlapping observations on the right screenshot", () => {
    let i = emptyIndex();
    i = recordObservation(i, {
      id: "o1",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
      note: "submit-btn",
      timestamp: 1,
      kind: "action",
    });
    i = recordObservation(i, {
      id: "o2",
      screenshotId: "s2",
      region: { x: 0, y: 0, w: 10, h: 10 },
      note: "other-screen",
      timestamp: 2,
    });
    const matches = lookupRegion(i, { screenshotId: "s1", region: { x: 5, y: 5, w: 3, h: 3 } });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.note).toBe("submit-btn");
  });

  it("lookupRegion respects minIoU + kind filter", () => {
    let i = emptyIndex();
    i = recordObservation(i, {
      id: "o1",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 10, h: 10 },
      note: "ok",
      timestamp: 1,
      kind: "action",
    });
    // Tiny overlap (1x1 / 100+1 ≈ 0.0099) — fails minIoU 0.5
    const r1 = lookupRegion(i, {
      screenshotId: "s1",
      region: { x: 9, y: 9, w: 1, h: 1 },
      minIoU: 0.5,
    });
    expect(r1).toHaveLength(0);
    // Wrong kind filter
    const r2 = lookupRegion(i, {
      screenshotId: "s1",
      region: { x: 1, y: 1, w: 5, h: 5 },
      kind: "error",
    });
    expect(r2).toHaveLength(0);
  });

  it("lookupPoint returns observations whose region contains the point", () => {
    let i = emptyIndex();
    i = recordObservation(i, {
      id: "o1",
      screenshotId: "s1",
      region: { x: 100, y: 100, w: 50, h: 50 },
      note: "btn",
      timestamp: 1,
    });
    expect(lookupPoint(i, { screenshotId: "s1", x: 120, y: 120 })).toHaveLength(1);
    expect(lookupPoint(i, { screenshotId: "s1", x: 5, y: 5 })).toHaveLength(0);
  });

  it("dropScreenshot removes an entire screenshot's entries", () => {
    let i = emptyIndex();
    i = recordObservation(i, {
      id: "o1",
      screenshotId: "s1",
      region: { x: 0, y: 0, w: 1, h: 1 },
      note: "x",
      timestamp: 1,
    });
    i = recordObservation(i, {
      id: "o2",
      screenshotId: "s2",
      region: { x: 0, y: 0, w: 1, h: 1 },
      note: "y",
      timestamp: 2,
    });
    const next = dropScreenshot(i, "s1");
    expect(indexSize(next)).toBe(1);
    expect(lookupPoint(next, { screenshotId: "s1", x: 0, y: 0 })).toHaveLength(0);
  });

  it("returns [] for unknown screenshot lookups", () => {
    const i = emptyIndex();
    expect(lookupRegion(i, { screenshotId: "nope", region: { x: 0, y: 0, w: 1, h: 1 } })).toHaveLength(0);
    expect(lookupPoint(i, { screenshotId: "nope", x: 0, y: 0 })).toHaveLength(0);
  });
});

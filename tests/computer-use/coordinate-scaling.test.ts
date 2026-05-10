import { describe, expect, it } from "vitest";
import {
  applyDownscale,
  buildContext,
  isPassThrough,
  recommendedViewSize,
  remapRegionToScreen,
  remapToScreen,
  type ScaleContext,
} from "../../src/computer-use/coordinate-scaling.js";

const RETINA: ScaleContext = {
  screenWidth: 2880,
  screenHeight: 1800,
  viewWidth: 1280,
  viewHeight: 800,
};

describe("coordinate-scaling", () => {
  describe("recommendedViewSize", () => {
    it("preserves aspect ratio at retina resolution", () => {
      const r = recommendedViewSize(2880, 1800);
      expect(r.viewWidth).toBeLessThanOrEqual(1280);
      expect(r.viewHeight).toBeLessThanOrEqual(800);
      const ratio = r.viewWidth / r.viewHeight;
      expect(ratio).toBeCloseTo(2880 / 1800, 1);
    });

    it("rounds to even integers", () => {
      const r = recommendedViewSize(1920, 1080);
      expect(r.viewWidth % 2).toBe(0);
      expect(r.viewHeight % 2).toBe(0);
    });

    it("respects custom maxes", () => {
      const r = recommendedViewSize(3840, 2160, { maxWidth: 800, maxHeight: 600 });
      expect(r.viewWidth).toBeLessThanOrEqual(800);
      expect(r.viewHeight).toBeLessThanOrEqual(600);
    });

    it("returns defaults on invalid inputs", () => {
      const r = recommendedViewSize(NaN, 0);
      expect(r.viewWidth).toBe(1280);
      expect(r.viewHeight).toBe(800);
    });
  });

  describe("remapToScreen", () => {
    it("scales view-space click to actual screen pixels", () => {
      const r = remapToScreen({ x: 640, y: 400 }, RETINA);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value).toEqual({ x: 1440, y: 900 });
      }
    });

    it("rejects non-finite coordinates", () => {
      const r = remapToScreen({ x: NaN, y: 0 }, RETINA);
      expect(r.ok).toBe(false);
    });

    it("rejects invalid context", () => {
      const r = remapToScreen({ x: 0, y: 0 }, { ...RETINA, viewWidth: 0 });
      expect(r.ok).toBe(false);
    });
  });

  describe("applyDownscale", () => {
    it("is the inverse of remapToScreen", () => {
      const original = { x: 640, y: 400 };
      const screen = remapToScreen(original, RETINA);
      expect(screen.ok).toBe(true);
      if (screen.ok) {
        const back = applyDownscale(screen.value, RETINA);
        expect(back.ok).toBe(true);
        if (back.ok) {
          expect(back.value.x).toBeCloseTo(original.x, 0);
          expect(back.value.y).toBeCloseTo(original.y, 0);
        }
      }
    });
  });

  describe("remapRegionToScreen", () => {
    it("scales region width and height", () => {
      const r = remapRegionToScreen({ x: 0, y: 0, w: 100, h: 50 }, RETINA);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value).toEqual({ x: 0, y: 0, w: 225, h: 113 });
      }
    });

    it("rejects negative or zero region size", () => {
      const r = remapRegionToScreen({ x: 0, y: 0, w: 0, h: 100 }, RETINA);
      expect(r.ok).toBe(false);
    });
  });

  describe("isPassThrough", () => {
    it("detects 1:1 monitors", () => {
      expect(isPassThrough({ screenWidth: 1280, screenHeight: 800, viewWidth: 1280, viewHeight: 800 })).toBe(
        true,
      );
    });

    it("detects scaled monitors", () => {
      expect(isPassThrough(RETINA)).toBe(false);
    });
  });

  describe("buildContext", () => {
    it("freezes valid contexts", () => {
      const r = buildContext({
        screenWidth: 100,
        screenHeight: 100,
        viewWidth: 50,
        viewHeight: 50,
      });
      expect(r.ok).toBe(true);
      if (r.ok) expect(Object.isFrozen(r.value)).toBe(true);
    });

    it("rejects invalid context", () => {
      const r = buildContext({
        screenWidth: -1,
        screenHeight: 0,
        viewWidth: 0,
        viewHeight: 0,
      });
      expect(r.ok).toBe(false);
    });
  });
});

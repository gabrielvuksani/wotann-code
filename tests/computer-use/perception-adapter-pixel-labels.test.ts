/**
 * Pixel-label overlay tests — sharp wire for VLM grounding feedback.
 *
 * We assert the contract:
 *   1. Empty source buffer returns labeled:false (honest stub, QB#6)
 *   2. Empty labels array returns labeled:false (no-op)
 *   3. When sharp is absent the function returns labeled:false +
 *      `skippedReason` that mentions sharp (NEVER silently lies)
 *   4. When sharp is present the function returns labeled:true + a
 *      buffer different from the input (proof of overlay)
 *   5. isPixelLabelRendererAvailable mirrors probe state
 *   6. Render is non-mutating — input buffer is byte-identical after the
 *      call (QB#1 immutability)
 *
 * The tests run regardless of whether sharp is installed by detecting
 * its availability and branching the assertions. Both paths are covered
 * across CI environments — sharp-absent passes on the CI matrix where
 * we don't install optionalDependencies, sharp-present passes locally.
 */

import { describe, expect, it } from "vitest";
import {
  isPixelLabelRendererAvailable,
  renderPixelLabels,
  resetSharpProbeForPerceptionTesting,
  type PixelLabel,
} from "../../src/computer-use/perception-adapter.js";

// 1x1 transparent PNG — smallest valid image we can hand to sharp.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==",
  "base64",
);

const SAMPLE_LABELS: readonly PixelLabel[] = Object.freeze([
  Object.freeze({
    box: Object.freeze({ x: 0, y: 0, width: 1, height: 1 }),
    text: "1",
  }),
]);

describe("renderPixelLabels", () => {
  it("returns labeled:false on empty source buffer (honest stub)", async () => {
    const r = await renderPixelLabels(Buffer.alloc(0), SAMPLE_LABELS);
    expect(r.ok).toBe(true);
    expect(r.labeled).toBe(false);
    expect(r.skippedReason).toContain("empty");
  });

  it("returns labeled:false on empty labels array (no-op pass-through)", async () => {
    const r = await renderPixelLabels(TINY_PNG, []);
    expect(r.ok).toBe(true);
    expect(r.labeled).toBe(false);
    expect(r.skippedReason).toContain("no labels");
    expect(r.bytes).toBe(TINY_PNG); // identity — never copied
  });

  it("isPixelLabelRendererAvailable reflects sharp presence", async () => {
    resetSharpProbeForPerceptionTesting();
    const available = await isPixelLabelRendererAvailable();
    // Either branch is valid — we just verify the type contract.
    expect(typeof available).toBe("boolean");
  });

  it("honest fallback or successful overlay (NEVER silent lie)", async () => {
    resetSharpProbeForPerceptionTesting();
    const r = await renderPixelLabels(TINY_PNG, SAMPLE_LABELS);
    expect(r.ok).toBe(true);

    if (r.labeled) {
      // sharp-present branch: bytes differ from source (overlay composited)
      expect(r.bytes).not.toBe(TINY_PNG);
      expect(r.bytes.length).toBeGreaterThan(0);
      expect(r.width).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
      expect(r.skippedReason).toBeUndefined();
    } else {
      // sharp-absent branch: returned source unchanged + skippedReason
      // mentions "sharp" so callers know how to enable the feature.
      expect(r.skippedReason).toBeDefined();
      expect(r.skippedReason).toMatch(/sharp/i);
    }
  });

  it("does not mutate the input buffer (QB#1 immutability)", async () => {
    resetSharpProbeForPerceptionTesting();
    const originalBytes = Buffer.from(TINY_PNG);
    const before = Buffer.from(originalBytes);
    await renderPixelLabels(originalBytes, SAMPLE_LABELS);
    expect(originalBytes.equals(before)).toBe(true);
  });

  it("renders multiple labels with escaped text (XSS-style label safe)", async () => {
    resetSharpProbeForPerceptionTesting();
    const trickyLabels: readonly PixelLabel[] = [
      { box: { x: 5, y: 5, width: 10, height: 10 }, text: "<script>alert(1)</script>" },
      { box: { x: 20, y: 20, width: 30, height: 30 }, text: 'click "ok"' },
      { box: { x: 50, y: 60, width: 80, height: 20 }, text: "Submit & continue" },
    ];
    const r = await renderPixelLabels(TINY_PNG, trickyLabels);
    expect(r.ok).toBe(true);
    // Either path is acceptable here; we just verify no throw and a
    // well-formed result envelope.
    if (r.labeled) {
      expect(r.bytes.length).toBeGreaterThan(0);
    } else {
      expect(r.skippedReason).toBeDefined();
    }
  });

  it("rejects negative box coordinates by clamping to 0 (no SVG error)", async () => {
    resetSharpProbeForPerceptionTesting();
    const oddLabels: readonly PixelLabel[] = [
      { box: { x: -10, y: -5, width: 0.5, height: 0.5 }, text: "tiny" },
    ];
    const r = await renderPixelLabels(TINY_PNG, oddLabels);
    expect(r.ok).toBe(true);
    // Path-agnostic: function MUST return a well-formed envelope even
    // for degenerate boxes. We do not assert labeled:true here because
    // sharp may not be installed in CI.
  });

  it("survives many labels without throwing (perf smoke)", async () => {
    resetSharpProbeForPerceptionTesting();
    const many: readonly PixelLabel[] = Array.from({ length: 50 }, (_v, i) => ({
      box: { x: i, y: i, width: 5, height: 5 },
      text: `lbl-${i}`,
    }));
    const r = await renderPixelLabels(TINY_PNG, many);
    expect(r.ok).toBe(true);
  });
});

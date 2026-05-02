import { describe, it, expect, beforeEach } from "vitest";
import {
  resizeImage,
  isSharpAvailable,
  resetSharpProbeForTesting,
} from "../../src/vision/resize.js";

const MIN_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00,
  0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x00,
  0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

describe("vision/resize — input validation", () => {
  beforeEach(() => {
    resetSharpProbeForTesting();
  });

  it("rejects empty bytes", async () => {
    const result = await resizeImage({
      bytes: Buffer.alloc(0),
      mime: "image/png",
      maxDimension: 1024,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("empty");
  });

  it("rejects maxDimension < 1", async () => {
    const result = await resizeImage({
      bytes: MIN_PNG_BYTES,
      mime: "image/png",
      maxDimension: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("maxDimension");
  });
});

describe("vision/resize — sharp-or-passthrough", () => {
  beforeEach(() => {
    resetSharpProbeForTesting();
  });

  it("returns passthrough OR resized — never silent drop", async () => {
    const result = await resizeImage({
      bytes: MIN_PNG_BYTES,
      mime: "image/png",
      maxDimension: 1024,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Either: sharp present → resized:true, OR sharp absent → resized:false
    // with skippedReason. NEVER returns resized:true with original bytes.
    if (result.resized) {
      expect(result.bytes).toBeInstanceOf(Buffer);
    } else {
      expect(result.skippedReason).toBeDefined();
      // QB#3 honest stub: passthrough means EXACTLY the original bytes.
      expect(result.bytes).toEqual(MIN_PNG_BYTES);
    }
  });

  it("isSharpAvailable returns boolean", async () => {
    const available = await isSharpAvailable();
    expect(typeof available).toBe("boolean");
  });

  it("GIF/HEIC fall back to passthrough with explicit reason", async () => {
    const result = await resizeImage({
      bytes: MIN_PNG_BYTES, // pretend it's a HEIC for this test
      mime: "image/heic",
      maxDimension: 1024,
    });
    // Without sharp, returns passthrough. With sharp, the HEIC fallback
    // path returns passthrough with skippedReason about format support.
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resized).toBe(false);
    expect(result.skippedReason).toBeDefined();
  });
});

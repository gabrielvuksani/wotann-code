import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromBuffer, fromPath, fromDataUrl, getIngestByteCap } from "../../src/vision/ingest.js";

// PNG magic + minimal valid IHDR for a 1×1 image (sniff-passing).
// Hex: 89 50 4E 47 0D 0A 1A 0A 00 00 00 0D 49 48 44 52 ...
const MIN_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, // IHDR length
  0x49, 0x48, 0x44, 0x52, // "IHDR"
  0x00, 0x00, 0x00, 0x01, // width 1
  0x00, 0x00, 0x00, 0x01, // height 1
  0x08, 0x06, 0x00, 0x00, 0x00, // bit depth, color, etc.
  0x1f, 0x15, 0xc4, 0x89, // CRC
  0x00, 0x00, 0x00, 0x0a, // IDAT length
  0x49, 0x44, 0x41, 0x54, // "IDAT"
  0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4, // CRC
  0x00, 0x00, 0x00, 0x00, // IEND length
  0x49, 0x45, 0x4e, 0x44, // "IEND"
  0xae, 0x42, 0x60, 0x82, // CRC
]);

// JPEG magic — SOI marker.
const MIN_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

describe("vision/ingest fromBuffer", () => {
  it("accepts a valid PNG and produces a VisionInput", () => {
    const result = fromBuffer(MIN_PNG_BYTES, { filename: "tiny.png" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input.kind).toBe("image");
    expect(result.input.mime).toBe("image/png");
    expect(result.input.filename).toBe("tiny.png");
    expect(result.input.source.kind).toBe("buffer");
    expect(result.input.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.input.sizeBytes).toBe(MIN_PNG_BYTES.length);
    expect(result.input.id).toMatch(/^v_[a-f0-9]{12}$/);
  });

  it("accepts a valid JPEG", () => {
    const result = fromBuffer(MIN_JPEG_BYTES);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input.mime).toBe("image/jpeg");
  });

  it("rejects spoofed MIME (claim disagrees with sniff)", () => {
    // PNG bytes claimed as JPEG — must fail.
    const result = fromBuffer(MIN_PNG_BYTES, { claimedMime: "image/jpeg" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("mime_rejected");
    expect(result.detail).toContain("disagrees");
  });

  it("accepts when claimedMime matches sniffed MIME", () => {
    const result = fromBuffer(MIN_PNG_BYTES, { claimedMime: "image/png" });
    expect(result.ok).toBe(true);
  });

  it("rejects empty buffer", () => {
    const result = fromBuffer(Buffer.alloc(0));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("io_error");
  });

  it("rejects bytes that don't match any allow-listed MIME", () => {
    const garbage = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
    const result = fromBuffer(garbage);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("mime_rejected");
  });

  it("rejects oversized inputs (>50 MB)", () => {
    // Don't actually allocate 50MB — instead fake size by providing claimed
    // size larger than the cap via a Buffer that's slightly over the cap.
    const cap = getIngestByteCap();
    const oversized = Buffer.alloc(cap + 1);
    // Plant a PNG signature at the start so MIME sniff has something to find.
    MIN_PNG_BYTES.copy(oversized, 0);
    const result = fromBuffer(oversized);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("size_exceeded");
  });

  it("hash is stable for identical bytes", () => {
    const a = fromBuffer(MIN_PNG_BYTES);
    const b = fromBuffer(MIN_PNG_BYTES);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.input.hash).toBe(b.input.hash);
  });
});

describe("vision/ingest fromPath", () => {
  it("reads from disk and ingests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vision-"));
    try {
      const path = join(dir, "tiny.png");
      writeFileSync(path, MIN_PNG_BYTES);
      const result = await fromPath(path);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.input.filename).toBe("tiny.png");
      expect(result.input.mime).toBe("image/png");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns io_error for non-existent path", async () => {
    const result = await fromPath("/nonexistent/abc/123.png");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("io_error");
  });
});

describe("vision/ingest fromDataUrl", () => {
  it("parses a valid data:image/png;base64 URL", () => {
    const url = `data:image/png;base64,${MIN_PNG_BYTES.toString("base64")}`;
    const result = fromDataUrl(url);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.input.mime).toBe("image/png");
  });

  it("rejects malformed data URL (no base64)", () => {
    const result = fromDataUrl("data:image/png,raw-text");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("data_url_malformed");
  });

  it("rejects non-data URL", () => {
    const result = fromDataUrl("https://example.com/img.png");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("data_url_malformed");
  });

  it("rejects when data URL claims a MIME that disagrees with the bytes", () => {
    // Bytes are PNG, claim is JPEG.
    const url = `data:image/jpeg;base64,${MIN_PNG_BYTES.toString("base64")}`;
    const result = fromDataUrl(url);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("mime_rejected");
  });
});

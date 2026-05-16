import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  canaryScreenshotDiff,
  ScreenshotMissingError,
  ScreenshotInvalidError,
} from "../../src/orchestration/canary-screenshot-diff.js";

// ── PNG builder ──────────────────────────────────────────
// We build PNGs by hand because the screenshot-diff module decodes them
// in-process; the tests need fixtures that round-trip our own decoder.

function makePng(width: number, height: number, fill: [number, number, number, number]): Buffer {
  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type (RGBA)
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // Raw scanlines: filter 0 + RGBA bytes
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const o = y * (1 + stride) + 1 + x * 4;
      raw[o] = fill[0];
      raw[o + 1] = fill[1];
      raw[o + 2] = fill[2];
      raw[o + 3] = fill[3];
    }
  }
  const idat = deflateSync(raw);

  return buildPng([
    { type: "IHDR", data: ihdr },
    { type: "IDAT", data: idat },
    { type: "IEND", data: Buffer.alloc(0) },
  ]);
}

/**
 * Build a 16-bit RGBA PNG — a variant the in-process decoder rejects
 * (`bitDepth !== 8` returns null). Used to verify that a silent
 * degradation to byte-hash surfaces a `degradeReason` on the result.
 */
function makePng16Bit(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 16; // bit depth (rejected by minimal decoder)
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  // Each sample is 2 bytes; channels=4 → stride=width*8.
  const stride = width * 8;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
  }
  const idat = deflateSync(raw);
  return buildPng([
    { type: "IHDR", data: ihdr },
    { type: "IDAT", data: idat },
    { type: "IEND", data: Buffer.alloc(0) },
  ]);
}

/**
 * Build an interlaced (Adam7) 8-bit RGBA PNG — also rejected by the
 * minimal decoder (`interlace !== 0` returns null).
 */
function makePngInterlaced(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 1; // Adam7 interlace
  // We don't need a valid Adam7 stream — the decoder bails on the IHDR
  // interlace check before parsing IDAT.
  const idat = deflateSync(Buffer.from([0]));
  return buildPng([
    { type: "IHDR", data: ihdr },
    { type: "IDAT", data: idat },
    { type: "IEND", data: Buffer.alloc(0) },
  ]);
}

function makePngHalfRed(width: number, height: number): Buffer {
  // Top half white, bottom half red, RGBA.
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    const isTop = y < height / 2;
    for (let x = 0; x < width; x++) {
      const o = y * (1 + stride) + 1 + x * 4;
      raw[o] = isTop ? 255 : 255; // R
      raw[o + 1] = isTop ? 255 : 0; // G
      raw[o + 2] = isTop ? 255 : 0; // B
      raw[o + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return buildPng([
    { type: "IHDR", data: ihdr },
    { type: "IDAT", data: idat },
    { type: "IEND", data: Buffer.alloc(0) },
  ]);
}

function buildPng(chunks: readonly { type: string; data: Buffer }[]): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts: Buffer[] = [sig];
  for (const { type, data } of chunks) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    parts.push(len, typeBuf, data, crc);
  }
  return Buffer.concat(parts);
}

function crc32(buf: Buffer): number {
  const TABLE: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    TABLE.push(c >>> 0);
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

describe("canaryScreenshotDiff", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-canary-test-"));
  });

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("returns diff=0 and regressed=false for identical PNGs", () => {
    const a = join(dir, "a.png");
    const b = join(dir, "b.png");
    const png = makePng(8, 8, [128, 128, 128, 255]);
    writeFileSync(a, png);
    writeFileSync(b, png);

    const result = canaryScreenshotDiff(a, b);
    expect(result.diff).toBe(0);
    expect(result.regressed).toBe(false);
    expect(result.decoded).toBe(true);
    expect(result.baselineFormat).toBe("png");
  });

  it("flags regression on dimension change", () => {
    const a = join(dir, "a.png");
    const b = join(dir, "b.png");
    writeFileSync(a, makePng(8, 8, [0, 0, 0, 255]));
    writeFileSync(b, makePng(10, 10, [0, 0, 0, 255]));

    const result = canaryScreenshotDiff(a, b);
    expect(result.diff).toBe(1);
    expect(result.regressed).toBe(true);
    expect(result.reason).toMatch(/dimensions differ/);
  });

  it("computes 50% pixel diff for half-different PNGs", () => {
    const a = join(dir, "white.png");
    const b = join(dir, "half-red.png");
    writeFileSync(a, makePng(8, 8, [255, 255, 255, 255]));
    writeFileSync(b, makePngHalfRed(8, 8));

    const result = canaryScreenshotDiff(a, b, { threshold: 0.1 });
    expect(result.decoded).toBe(true);
    expect(result.diff).toBeCloseTo(0.5, 1);
    expect(result.regressed).toBe(true);
  });

  it("does not flag regression when diff is below threshold", () => {
    const a = join(dir, "white.png");
    const b = join(dir, "off-white.png");
    writeFileSync(a, makePng(8, 8, [255, 255, 255, 255]));
    // Within channelTolerance default (8) — should diff to 0.
    writeFileSync(b, makePng(8, 8, [250, 250, 250, 255]));

    const result = canaryScreenshotDiff(a, b);
    expect(result.regressed).toBe(false);
    expect(result.diff).toBe(0);
  });

  it("throws when baseline file is missing", () => {
    expect(() =>
      canaryScreenshotDiff(join(dir, "missing.png"), join(dir, "also-missing.png")),
    ).toThrow(ScreenshotMissingError);
  });

  it("throws ScreenshotInvalidError on non-image bytes", () => {
    const a = join(dir, "bad.bin");
    const b = join(dir, "good.png");
    writeFileSync(a, Buffer.from("not an image"));
    writeFileSync(b, makePng(2, 2, [0, 0, 0, 255]));
    expect(() => canaryScreenshotDiff(a, b)).toThrow(ScreenshotInvalidError);
  });

  it("emits degradeReason when the baseline PNG is 16-bit (decoder skip)", () => {
    const a = join(dir, "16bit.png");
    const b = join(dir, "8bit.png");
    writeFileSync(a, makePng16Bit(4, 4));
    writeFileSync(b, makePng(4, 4, [255, 255, 255, 255]));

    const result = canaryScreenshotDiff(a, b);
    expect(result.decoded).toBe(false);
    expect(result.baselineFormat).toBe("png");
    expect(result.currentFormat).toBe("png");
    // Dashboards key on this so a silent degrade is visible:
    expect(result.degradeReason).toBeDefined();
    expect(result.degradeReason).toMatch(/png-decode-failed/);
  });

  it("emits degradeReason when an interlaced PNG slips through", () => {
    const a = join(dir, "interlaced.png");
    const b = join(dir, "baseline.png");
    writeFileSync(a, makePngInterlaced(4, 4));
    writeFileSync(b, makePng(4, 4, [0, 0, 0, 255]));

    const result = canaryScreenshotDiff(a, b);
    expect(result.decoded).toBe(false);
    expect(result.degradeReason).toMatch(/png-decode-failed/);
  });

  it("does NOT set degradeReason when the pixel decode succeeded", () => {
    const a = join(dir, "ok-a.png");
    const b = join(dir, "ok-b.png");
    writeFileSync(a, makePng(8, 8, [128, 128, 128, 255]));
    writeFileSync(b, makePng(8, 8, [128, 128, 128, 255]));

    const result = canaryScreenshotDiff(a, b);
    expect(result.decoded).toBe(true);
    expect(result.degradeReason).toBeUndefined();
  });
});

describe("canary-screenshot-diff — wired into canary-monitor", () => {
  it("exposes canaryScreenshotDiff from canary-monitor module", async () => {
    const mod = await import("../../src/orchestration/canary-monitor.js");
    expect(typeof mod.canaryScreenshotDiff).toBe("function");
  });
});

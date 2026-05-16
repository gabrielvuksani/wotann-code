/**
 * Canary Screenshot Diff — port of gstack's `/canary` post-deploy
 * screenshot-comparison gate.
 *
 * Reads pre-deploy (baseline) and post-deploy (current) screenshots from
 * disk, validates both are real image formats via `magic-bytes.js`, and
 * computes a per-pixel diff ratio. If the diff exceeds a threshold the
 * canary is considered REGRESSED — caller can roll back.
 *
 * Why no external image-diff lib: WOTANN's bundle policy keeps the
 * dependency footprint minimal. PNG decoding is implemented in-process
 * with the absolute minimum surface (8-bit RGB/RGBA, no interlace).
 * For JPEG and other formats we degrade to byte-hash comparison —
 * less precise, but honest about what it measures (NO pretend pixel diff
 * on a format we can't decode).
 *
 * Quality bars:
 *   - QB#6: honest stub — when format isn't decodable we return
 *     `decoded: false` and use byte-hash, never pretending a pixel diff.
 *   - QB#13: production code path always runs; no env-gated branches.
 *   - Immutable result via Object.freeze.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { filetypeinfo } from "magic-bytes.js";

const require = createRequire(import.meta.url);

// ── Types ─────────────────────────────────────────────────

/**
 * Result of comparing two screenshots. When `decoded` is true, both
 * images were decoded pixel-by-pixel and `diff` is a real per-pixel
 * ratio. When `decoded` is false, the diff is a coarse byte-hash
 * comparison and `degradeReason` explains why the pixel decode was
 * skipped — dashboards SHOULD surface this so a silent degradation
 * (e.g. 16-bit PNGs landing in CI) doesn't go unnoticed.
 */
export interface ScreenshotDiffResult {
  readonly baseline: string;
  readonly current: string;
  /**
   * 0.0 (identical) to 1.0 (maximal divergence). When `decoded` is false,
   * this is 0.0 if byte-hashes match, else 1.0 (no middle ground).
   */
  readonly diff: number;
  readonly regressed: boolean;
  /** True when both images were decoded pixel-by-pixel. */
  readonly decoded: boolean;
  readonly baselineFormat: string;
  readonly currentFormat: string;
  readonly threshold: number;
  readonly reason: string;
  /**
   * Present ONLY when `decoded` is false. Describes why the pixel decode
   * was skipped or failed — e.g. "format-not-png" (different formats),
   * "png-decode-failed-baseline" (PNG variant our minimal decoder rejects:
   * 16-bit, interlaced, indexed-color, etc.). Dashboards should display
   * this so silent degradation surfaces as a metric, not a black box.
   */
  readonly degradeReason?: string;
}

export interface ScreenshotDiffOptions {
  /**
   * Diff ratio above which `regressed` is true. Default 0.05 (5% of
   * pixels differ). gstack uses 5% as the default in its `/canary` skill.
   */
  readonly threshold?: number;
  /**
   * Per-channel tolerance: pixels are "equal" if every channel differs
   * by ≤ this amount (0-255). Default 8 — slack for anti-aliasing.
   */
  readonly channelTolerance?: number;
}

const DEFAULT_THRESHOLD = 0.05;
const DEFAULT_CHANNEL_TOLERANCE = 8;

// ── Errors ────────────────────────────────────────────────

export class ScreenshotMissingError extends Error {
  override readonly name = "ScreenshotMissingError" as const;
  constructor(path: string) {
    super(`Screenshot file does not exist: ${path}`);
  }
}

export class ScreenshotInvalidError extends Error {
  override readonly name = "ScreenshotInvalidError" as const;
  constructor(path: string, reason: string) {
    super(`Screenshot at ${path} failed validation: ${reason}`);
  }
}

// ── Format detection ──────────────────────────────────────

const SUPPORTED_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "tiff",
]);

function detectFormat(bytes: Uint8Array): string {
  const info = filetypeinfo(bytes);
  if (info.length === 0) return "unknown";
  // magic-bytes returns typeName like "png" / "jpg" — use the first.
  const head = info[0];
  if (head === undefined) return "unknown";
  return (head.typename ?? "unknown").toLowerCase();
}

// ── PNG decoder (minimal) ────────────────────────────────

/**
 * Minimal PNG decoder. Handles 8-bit RGB and RGBA, no interlace, single
 * IDAT chunk (split IDATs are concatenated). Returns null on any decoding
 * failure — caller falls back to byte-hash.
 *
 * This is a screenshot-diff helper, not a general PNG library: it accepts
 * only the variant our screenshot probes produce (uncompressed, baseline,
 * no interlace, 8-bit channels). Returning null is the contract for
 * "decode failed" so we never silently produce wrong pixels.
 */
function decodePng(bytes: Uint8Array): {
  readonly width: number;
  readonly height: number;
  readonly channels: 3 | 4;
  readonly rgba: Uint8Array;
} | null {
  // PNG signature
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== sig[i]) return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Uint8Array[] = [];

  // Walk chunks until IEND.
  while (offset + 8 <= bytes.length) {
    const length =
      ((bytes[offset]! << 24) |
        (bytes[offset + 1]! << 16) |
        (bytes[offset + 2]! << 8) |
        bytes[offset + 3]!) >>>
      0;
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;

    if (type === "IHDR") {
      width =
        ((bytes[dataStart]! << 24) |
          (bytes[dataStart + 1]! << 16) |
          (bytes[dataStart + 2]! << 8) |
          bytes[dataStart + 3]!) >>>
        0;
      height =
        ((bytes[dataStart + 4]! << 24) |
          (bytes[dataStart + 5]! << 16) |
          (bytes[dataStart + 6]! << 8) |
          bytes[dataStart + 7]!) >>>
        0;
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      interlace = bytes[dataStart + 12]!;
    } else if (type === "IDAT") {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }

    offset = dataEnd + 4; // skip CRC
  }

  if (bitDepth !== 8 || interlace !== 0) return null;
  // Color type 2 = RGB (3 channels), 6 = RGBA (4 channels).
  const channels: 3 | 4 | null = colorType === 2 ? 3 : colorType === 6 ? 4 : null;
  if (channels === null) return null;
  if (width === 0 || height === 0) return null;
  if (idatChunks.length === 0) return null;

  // Concatenate IDAT chunks and inflate.
  const total = idatChunks.reduce((a, c) => a + c.length, 0);
  const compressed = new Uint8Array(total);
  let writePos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, writePos);
    writePos += chunk.length;
  }

  let inflated: Buffer;
  try {
    const zlib = require("node:zlib") as typeof import("node:zlib");
    inflated = zlib.inflateSync(Buffer.from(compressed));
  } catch {
    return null;
  }

  // Each scanline is 1 filter byte + width*channels bytes.
  const stride = width * channels;
  const expected = height * (1 + stride);
  if (inflated.length !== expected) return null;

  // Apply filters (None, Sub, Up, Average, Paeth).
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filterOffset = y * (1 + stride);
    const filter = inflated[filterOffset]!;
    const rowStart = filterOffset + 1;
    const outStart = y * stride;
    const prevOutStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const cur = inflated[rowStart + x]!;
      const left = x >= channels ? raw[outStart + x - channels]! : 0;
      const up = y > 0 ? raw[prevOutStart + x]! : 0;
      const upLeft = x >= channels && y > 0 ? raw[prevOutStart + x - channels]! : 0;

      let recon: number;
      switch (filter) {
        case 0:
          recon = cur;
          break;
        case 1:
          recon = (cur + left) & 0xff;
          break;
        case 2:
          recon = (cur + up) & 0xff;
          break;
        case 3:
          recon = (cur + ((left + up) >> 1)) & 0xff;
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          recon = (cur + pred) & 0xff;
          break;
        }
        default:
          return null;
      }
      raw[outStart + x] = recon;
    }
  }

  // Normalize to RGBA if needed.
  if (channels === 4) {
    return { width, height, channels: 4, rgba: raw };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = raw[i * 3]!;
    rgba[i * 4 + 1] = raw[i * 3 + 1]!;
    rgba[i * 4 + 2] = raw[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, channels: 4, rgba };
}

// ── Diff ──────────────────────────────────────────────────

function pixelDiff(a: Uint8Array, b: Uint8Array, tolerance: number): number {
  // Both buffers are RGBA. Count pixels where any channel differs by more
  // than `tolerance`. Returns ratio of differing pixels.
  if (a.length !== b.length) return 1.0;
  if (a.length === 0) return 0.0;
  const pixelCount = a.length / 4;
  let differing = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs(a[i]! - b[i]!) > tolerance ||
      Math.abs(a[i + 1]! - b[i + 1]!) > tolerance ||
      Math.abs(a[i + 2]! - b[i + 2]!) > tolerance ||
      Math.abs(a[i + 3]! - b[i + 3]!) > tolerance
    ) {
      differing++;
    }
  }
  return differing / pixelCount;
}

function hashBytes(bytes: Uint8Array): string {
  const h = createHash("sha256");
  h.update(bytes);
  return h.digest("hex");
}

// ── Public API ────────────────────────────────────────────

export function canaryScreenshotDiff(
  baselinePath: string,
  currentPath: string,
  options?: ScreenshotDiffOptions,
): ScreenshotDiffResult {
  if (!existsSync(baselinePath)) throw new ScreenshotMissingError(baselinePath);
  if (!existsSync(currentPath)) throw new ScreenshotMissingError(currentPath);

  const baselineBytes = readFileSync(baselinePath);
  const currentBytes = readFileSync(currentPath);
  const threshold = options?.threshold ?? DEFAULT_THRESHOLD;
  const channelTolerance = options?.channelTolerance ?? DEFAULT_CHANNEL_TOLERANCE;

  const baselineFormat = detectFormat(baselineBytes);
  const currentFormat = detectFormat(currentBytes);

  if (!SUPPORTED_IMAGE_TYPES.has(baselineFormat)) {
    throw new ScreenshotInvalidError(baselinePath, `unrecognized image format "${baselineFormat}"`);
  }
  if (!SUPPORTED_IMAGE_TYPES.has(currentFormat)) {
    throw new ScreenshotInvalidError(currentPath, `unrecognized image format "${currentFormat}"`);
  }

  // Try PNG-decoded pixel diff first. Track WHY we degrade if we have to.
  let degradeReason: string | undefined;
  if (baselineFormat === "png" && currentFormat === "png") {
    const a = decodePng(baselineBytes);
    const b = decodePng(currentBytes);
    if (a && b) {
      if (a.width !== b.width || a.height !== b.height) {
        // Dimension change is automatic regression.
        return Object.freeze({
          baseline: baselinePath,
          current: currentPath,
          diff: 1.0,
          regressed: true,
          decoded: true,
          baselineFormat,
          currentFormat,
          threshold,
          reason: `dimensions differ: baseline ${a.width}x${a.height} vs current ${b.width}x${b.height}`,
        });
      }
      const diff = pixelDiff(a.rgba, b.rgba, channelTolerance);
      return Object.freeze({
        baseline: baselinePath,
        current: currentPath,
        diff,
        regressed: diff > threshold,
        decoded: true,
        baselineFormat,
        currentFormat,
        threshold,
        reason: `${(diff * 100).toFixed(2)}% of pixels differ (threshold ${(threshold * 100).toFixed(2)}%)`,
      });
    }
    // At least one PNG didn't decode — surface which one(s) so a 16-bit
    // / interlaced / indexed PNG showing up in CI is visible to the
    // dashboard, not a silent degrade.
    if (!a && !b) {
      degradeReason = "png-decode-failed-both";
    } else if (!a) {
      degradeReason = "png-decode-failed-baseline";
    } else {
      degradeReason = "png-decode-failed-current";
    }
  } else if (baselineFormat !== currentFormat) {
    // Format mismatch — we can byte-hash either way, but flag it.
    degradeReason = `format-mismatch:${baselineFormat}-vs-${currentFormat}`;
  } else {
    // Both same non-PNG format. We don't ship a decoder for it.
    degradeReason = `unsupported-format:${baselineFormat}`;
  }

  // Fallback: byte-hash comparison. Honest about being a coarse check.
  const baseHash = hashBytes(baselineBytes);
  const currHash = hashBytes(currentBytes);
  const identical = baseHash === currHash;
  return Object.freeze({
    baseline: baselinePath,
    current: currentPath,
    diff: identical ? 0.0 : 1.0,
    regressed: !identical,
    decoded: false,
    baselineFormat,
    currentFormat,
    threshold,
    reason: identical
      ? "byte-identical (no pixel-level decode available for this format pair)"
      : "byte-hashes differ (no pixel-level decode available — degraded to coarse byte check)",
    degradeReason,
  });
}

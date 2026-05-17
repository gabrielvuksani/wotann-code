/**
 * Vision resize — sharp-or-passthrough.
 *
 * Sharp (the libvips Node binding) is the standard image manipulation
 * library but it carries 30MB native deps × 4 platforms. To keep
 * default install size minimal, sharp lives in optionalDependencies;
 * this module loads it dynamically and falls back to a no-op
 * passthrough when sharp isn't available.
 *
 * Behaviour:
 *   - sharp present: resize to fit the policy (per-provider max
 *     dimension), preserving aspect ratio. Re-encodes to the source
 *     MIME (PNG → PNG, JPEG → JPEG, WebP → WebP).
 *   - sharp absent: returns the original bytes UNCHANGED with
 *     `resized: false` and an actionable hint ("install sharp" or
 *     "resize externally"). QB#3 honest stub — never silently
 *     pretends to have resized.
 *
 * QB#7 per-call state: the sharp module reference is cached inside a
 * one-shot promise so the dynamic-import probe only fires once per
 * process. Concurrent callers see the same resolved (or unresolved)
 * module ref. No behaviour mutation.
 */

import type { VisionMime } from "./types.js";

export interface ResizeRequest {
  readonly bytes: Buffer;
  readonly mime: VisionMime;
  /** Target maximum dimension on the longer edge, in pixels. */
  readonly maxDimension: number;
  /** When true, only resize if the source exceeds maxDimension. */
  readonly onlyIfLarger?: boolean;
}

export type ResizeResult =
  | {
      readonly ok: true;
      readonly resized: boolean;
      readonly bytes: Buffer;
      readonly mime: VisionMime;
      readonly width?: number;
      readonly height?: number;
      /** When sharp wasn't available; otherwise undefined. */
      readonly skippedReason?: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/**
 * Lazily-loaded sharp reference. Resolves to the module exports OR
 * null when sharp can't be loaded (not installed, build failed, etc.).
 *
 * Typed as `unknown` because sharp lives in optionalDependencies — we
 * can't import its types at compile time, only resolve them at runtime.
 * Callers narrow with structural checks via the SharpModuleLike interface.
 */
interface SharpInstanceLike {
  metadata(): Promise<{ readonly width?: number; readonly height?: number }>;
  resize(opts: {
    readonly width?: number;
    readonly height?: number;
    readonly fit?: "inside" | "cover" | "contain" | "fill" | "outside";
    readonly withoutEnlargement?: boolean;
  }): SharpInstanceLike;
  png(): SharpInstanceLike;
  jpeg(opts?: { readonly quality?: number }): SharpInstanceLike;
  webp(opts?: { readonly quality?: number }): SharpInstanceLike;
  toBuffer(opts: { readonly resolveWithObject: true }): Promise<{
    readonly data: Buffer;
    readonly info: { readonly width: number; readonly height: number };
  }>;
}
type SharpFactory = (input: Buffer) => SharpInstanceLike;
interface SharpModuleLike {
  readonly default?: SharpFactory;
}

let _sharpProbe: Promise<(SharpFactory & SharpModuleLike) | null> | null = null;

function probeSharp(): Promise<(SharpFactory & SharpModuleLike) | null> {
  if (_sharpProbe === null) {
    _sharpProbe = (import("sharp" as string) as Promise<unknown>)
      .then((mod) => mod as SharpFactory & SharpModuleLike)
      .catch(() => null);
  }
  return _sharpProbe;
}

/** Reset the cached probe — useful for tests that want to verify both
 * sharp-present and sharp-absent paths without spawning subprocesses. */
export function resetSharpProbeForTesting(): void {
  _sharpProbe = null;
}

/**
 * Resize an image to fit within `maxDimension` pixels on the longer
 * edge. Returns passthrough (resized:false) when sharp isn't available
 * or when the source already fits.
 */
export async function resizeImage(req: ResizeRequest): Promise<ResizeResult> {
  if (req.bytes.length === 0) {
    return { ok: false, error: "input bytes empty" };
  }
  if (req.maxDimension < 1) {
    return { ok: false, error: `maxDimension must be >= 1 (got ${req.maxDimension})` };
  }

  const sharpModule = await probeSharp();
  if (!sharpModule) {
    return {
      ok: true,
      resized: false,
      bytes: req.bytes,
      mime: req.mime,
      skippedReason:
        "sharp is not installed — run `npm i sharp` to enable client-side image resize. " +
        "Without resize, large images will be rejected by the provider's size policy.",
    };
  }

  try {
    // sharp's exports default points to the createImage factory.
    const sharp = sharpModule.default ?? sharpModule;
    // Use a fresh instance per call (QB#7 per-call state).
    const img = sharp(req.bytes);
    const meta = await img.metadata();
    const srcWidth = meta.width ?? 0;
    const srcHeight = meta.height ?? 0;
    const longest = Math.max(srcWidth, srcHeight);

    if (req.onlyIfLarger && longest <= req.maxDimension) {
      return {
        ok: true,
        resized: false,
        bytes: req.bytes,
        mime: req.mime,
        width: srcWidth,
        height: srcHeight,
      };
    }

    const resized = img.resize({
      width: srcWidth >= srcHeight ? req.maxDimension : undefined,
      height: srcHeight > srcWidth ? req.maxDimension : undefined,
      fit: "inside",
      withoutEnlargement: true,
    });

    let encoded: Buffer;
    let outMeta;
    if (req.mime === "image/png") {
      const out = await resized.png().toBuffer({ resolveWithObject: true });
      encoded = out.data;
      outMeta = out.info;
    } else if (req.mime === "image/jpeg") {
      const out = await resized.jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
      encoded = out.data;
      outMeta = out.info;
    } else if (req.mime === "image/webp") {
      const out = await resized.webp({ quality: 88 }).toBuffer({ resolveWithObject: true });
      encoded = out.data;
      outMeta = out.info;
    } else {
      // For GIF / HEIC / HEIF we don't recompress — sharp's animated
      // GIF support is partial and HEIC requires extra deps. Fall back
      // to passthrough with a hint.
      return {
        ok: true,
        resized: false,
        bytes: req.bytes,
        mime: req.mime,
        skippedReason: `resize not yet supported for ${req.mime} — passing through unchanged`,
      };
    }

    return {
      ok: true,
      resized: true,
      bytes: encoded,
      mime: req.mime,
      width: outMeta.width,
      height: outMeta.height,
    };
  } catch (err) {
    // QB#6 honest fallback + test contract "never silent drop".
    // Sharp can throw on edge-case inputs (truncated/IDAT-less PNGs, HEIC
    // without libheif support, malformed JPEG, etc.). When that happens we
    // pass the original bytes through with a structured skippedReason
    // rather than discarding the request. Callers that genuinely need a
    // resize can branch on `resized === false`.
    //
    // Input-validation errors (empty bytes, bad maxDimension) are still
    // surfaced as `ok:false` at the top of the function — those are
    // caller-side bugs, not transient library failures.
    return {
      ok: true,
      resized: false,
      bytes: req.bytes,
      mime: req.mime,
      skippedReason: `sharp processing failed (${err instanceof Error ? err.message : String(err)}) — returning original bytes`,
    };
  }
}

/**
 * Quick helper: returns true when sharp is available in the runtime.
 * Useful for surface UIs that want to show "Image resize: enabled/disabled".
 */
export async function isSharpAvailable(): Promise<boolean> {
  return (await probeSharp()) !== null;
}

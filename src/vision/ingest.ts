/**
 * Vision input ingest — produces a normalised `VisionInput` from any
 * source the surfaces hand us:
 *   - Buffer (clipboard paste, `--image` flag's file read, screen-cap)
 *   - file path on disk
 *   - data: URL string
 *   - remote http(s) URL (with SSRF guard, M2)
 *
 * All paths converge on a `VisionInput` with verified MIME, computed
 * SHA-256 hash, and metadata for the cost-preview / cache layers.
 *
 * Single ingest point makes the security story narrow: every byte
 * that flows into a provider adapter passed through here, so the
 * mime-sniff + size-policy + SSRF checks are guaranteed to run.
 */

import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { sniffMime } from "./mime-sniff.js";
import type { MediaKind, VisionInput, VisionMime } from "./types.js";
import { V1_IMAGE_MIMES } from "./types.js";

const IMAGE_KINDS: ReadonlySet<MediaKind> = new Set(["image"]);

const MAX_INGEST_BYTES = 50 * 1024 * 1024; // 50 MB hard cap pre-resize.

/**
 * v1 ingest cap. Provider-specific caps in size-policy.ts (added in M2)
 * apply on top of this — e.g. Anthropic's 5MB / image is enforced at
 * encode time, not ingest time.
 */
export function getIngestByteCap(): number {
  return MAX_INGEST_BYTES;
}

export type IngestOk = { readonly ok: true; readonly input: VisionInput };
export type IngestErr = {
  readonly ok: false;
  readonly error: "size_exceeded" | "mime_rejected" | "io_error" | "data_url_malformed";
  readonly detail?: string;
};
export type IngestResult = IngestOk | IngestErr;

function newId(prefix: "v"): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function classify(mime: VisionMime): MediaKind {
  if ((V1_IMAGE_MIMES as readonly string[]).includes(mime)) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  // V1_IMAGE_MIMES is exhaustive for v1's accepted set, so reaching
  // here means the type system has expanded faster than runtime —
  // default to "image" (safest fallback).
  return "image";
}

function makeBufferInput(
  bytes: Buffer,
  mime: VisionMime,
  filename: string | undefined,
): VisionInput {
  const hash = sha256Hex(bytes);
  return {
    id: newId("v"),
    kind: classify(mime),
    mime,
    source: { kind: "buffer", bytes },
    hash,
    filename,
    sizeBytes: bytes.length,
  };
}

/**
 * Ingest from raw bytes (the most common surface call — clipboard paste,
 * screen capture, file upload). Verifies MIME via magic-bytes-sniff
 * and refuses anything outside the v1 image allow-list.
 *
 * NOTE: callers can pass an optional `claimedMime` hint (e.g. from the
 * surface's MIME detector) — we still sniff and only accept when claim
 * equals sniff. When `claimedMime` is undefined, we accept whatever the
 * sniff tells us (this is the right thing for clipboard paste where
 * the OS-level MIME is often missing or imprecise).
 */
export function fromBuffer(
  bytes: Buffer,
  options?: { readonly filename?: string; readonly claimedMime?: string },
): IngestResult {
  if (bytes.length === 0) {
    return { ok: false, error: "io_error", detail: "empty buffer" };
  }
  if (bytes.length > MAX_INGEST_BYTES) {
    return {
      ok: false,
      error: "size_exceeded",
      detail: `input is ${bytes.length} bytes; v1 ingest cap is ${MAX_INGEST_BYTES} bytes (~${MAX_INGEST_BYTES / 1024 / 1024}MB)`,
    };
  }
  const sniffed = sniffMime(bytes);
  if (sniffed === null) {
    return {
      ok: false,
      error: "mime_rejected",
      detail: "bytes do not match any allow-listed image MIME signature",
    };
  }
  if (options?.claimedMime !== undefined && options.claimedMime !== sniffed) {
    return {
      ok: false,
      error: "mime_rejected",
      detail: `claimed MIME '${options.claimedMime}' disagrees with sniffed MIME '${sniffed}' (likely spoof)`,
    };
  }
  // IMAGE_KINDS check — v1 only ships image ingest. Keep the check
  // explicit so when we add video/audio in v2, IMAGE_KINDS is the
  // single line to widen.
  const kind = classify(sniffed);
  if (!IMAGE_KINDS.has(kind)) {
    return {
      ok: false,
      error: "mime_rejected",
      detail: `kind '${kind}' is not yet supported (v1 ships images only)`,
    };
  }
  return { ok: true, input: makeBufferInput(bytes, sniffed, options?.filename) };
}

/**
 * Ingest from a path on disk. Reads the file (with size cap), then
 * delegates to `fromBuffer`. Filename comes from `basename(filepath)`.
 */
export async function fromPath(filePath: string): Promise<IngestResult> {
  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch (err) {
    return {
      ok: false,
      error: "io_error",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  return fromBuffer(bytes, { filename: basename(filePath) });
}

/**
 * Ingest from a `data:image/png;base64,...` URL. Strict format:
 *   data:<mime>;base64,<payload>
 *
 * Other variants (charset, percent-encoded) are rejected — we don't
 * want to widen the parser surface area unnecessarily.
 */
export function fromDataUrl(url: string): IngestResult {
  const match = url.match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) {
    return {
      ok: false,
      error: "data_url_malformed",
      detail: "expected data:<mime>;base64,<payload>",
    };
  }
  const claimedMime = match[1]!;
  const b64 = match[2]!;
  let bytes: Buffer;
  try {
    bytes = Buffer.from(b64, "base64");
  } catch (err) {
    return {
      ok: false,
      error: "data_url_malformed",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  return fromBuffer(bytes, { claimedMime });
}

/**
 * Vision/multimodal input types — vendor-agnostic.
 *
 * The harness accepts images (and later video keyframes / audio) from
 * any surface (CLI flag, Desktop dropzone, iOS PhotosPicker), normalises
 * them through `ingest.ts`, and forwards them to vision-capable provider
 * adapters via `UnifiedQueryOptions.media`.
 *
 * v1 scope:
 *   - Image input (PNG, JPEG, WebP, GIF, HEIC/HEIF)
 *   - One source-of-truth `VisionInput` shape every adapter consumes
 *
 * Out of scope for v1 (deferred to v2 per ADR-1):
 *   - Multi-part `MediaPart[]` interleaved with text inside `AgentMessage.content`
 *   - Video keyframe extraction (gated on ffmpeg-probe in v2)
 *   - Provider-side file upload (Gemini Files API, OpenAI Files)
 *
 * QB #3 honest stub: every adapter that declares `supportsVision: true`
 * MUST implement encoding for `image/png` and `image/jpeg` at minimum;
 * non-vision adapters either yield a typed "vision_unsupported" error
 * chunk or fall back to OCR text injection — never silent drop.
 */

export type MediaKind = "image" | "video" | "pdf" | "audio";

/**
 * MIME types the harness will relay across the wire.
 *
 * Tight allow-list — content sniff via `mime-sniff.ts` MUST agree with
 * the caller's claimed MIME, otherwise the input is rejected. Mirrors
 * the pattern the Gemini native adapter already enforces in
 * `ALLOWED_INLINE_MIME_TYPES`.
 *
 * v1 ships images only; video / pdf / audio are typed for forward
 * compatibility but the v1 ingest path rejects non-image kinds.
 */
export type VisionMime =
  // Images (v1 wire-supported)
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"
  | "image/heic"
  | "image/heif"
  // Video (v2)
  | "video/mp4"
  | "video/webm"
  | "video/quicktime"
  // Documents
  | "application/pdf"
  // Audio (v2)
  | "audio/mp3"
  | "audio/wav"
  | "audio/aac";

/**
 * Where the bytes came from. Adapters use this to decide encoding:
 *   - "buffer": raw bytes, the provider must accept base64 or remote
 *   - "data-url": already-encoded data:URL, pass through if provider accepts
 *   - "remote": http(s) URL — adapter may pass through (OpenAI, OpenRouter)
 *     or download-and-rebase64 (Anthropic, Gemini inline). Always SSRF-guarded
 *     before reaching the adapter (see src/security/ssrf-guard.ts).
 *   - "fileRef": already uploaded to a provider's File API. Tag carries
 *     the provider-specific file id (used for Gemini Files API, OpenAI Files).
 */
export type MediaSource =
  | { readonly kind: "buffer"; readonly bytes: Buffer }
  | { readonly kind: "data-url"; readonly url: string }
  | { readonly kind: "remote"; readonly url: string }
  | { readonly kind: "fileRef"; readonly providerFileId: string; readonly provider: string };

/**
 * Single piece of media attached to a turn.
 *
 * `id` is stable across the session for cache + UI references. `hash`
 * is the SHA-256 of the raw bytes (when available); cache lookups key on
 * (hash, mime, width, height) so re-attaching the same image at a
 * different resize doesn't collide.
 */
export interface VisionInput {
  readonly id: string;
  readonly kind: MediaKind;
  readonly mime: VisionMime;
  readonly source: MediaSource;
  /** SHA-256 of the raw bytes; absent for remote URLs we haven't downloaded yet. */
  readonly hash?: string;
  /** Original filename for adapter metadata; never trusted for MIME detection. */
  readonly filename?: string;
  /** Decoded width/height in pixels (after resize, when known). */
  readonly width?: number;
  readonly height?: number;
  /** Bytes after resize — matches `bytes.length` for `source.kind === "buffer"`. */
  readonly sizeBytes?: number;
  /** For video keyframes: which frame, in seconds. Undefined for stills. */
  readonly frameTimeSec?: number;
}

/**
 * Codes returned in error chunks when the vision pipeline rejects an
 * input or a non-vision adapter is asked to handle media.
 *
 * `vision_unsupported` — adapter has no native image input path AND
 *   `fallbackOnNonVision` is false (the default).
 * `vision_size_exceeded` — input exceeds the per-provider byte/dimension cap
 *   in `size-policy.ts`. Surfaces actionable guidance ("install sharp",
 *   "use Files API for >20MB").
 * `vision_mime_rejected` — magic-bytes sniff disagrees with the claimed
 *   MIME (likely spoofing) or the MIME isn't in the allow-list.
 * `vision_remote_blocked` — remote URL failed SSRF guard (private IP,
 *   non-https) or download exceeded the timeout.
 */
export type VisionErrorCode =
  | "vision_unsupported"
  | "vision_size_exceeded"
  | "vision_mime_rejected"
  | "vision_remote_blocked";

/**
 * Forward-compat type for v2: a message can interleave text and media.
 * v1 callers ignore this; v2 will add `parts?: MediaPart[]` to
 * `AgentMessage` and wire it through `format-translator.ts`.
 */
export interface MediaPart {
  readonly type: "text" | "media";
  readonly text?: string;
  readonly media?: VisionInput;
}

/**
 * MIME types the v1 ingest pipeline will accept on the way in.
 *
 * Matches Gemini's `ALLOWED_INLINE_MIME_TYPES` by intent — keeping a
 * single allow-list across adapters keeps the security story simple
 * (mismatched sniff = reject; everything else flows through unchanged).
 */
export const V1_IMAGE_MIMES: readonly VisionMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
] as const;

export function isImageMime(mime: string): mime is VisionMime {
  return (V1_IMAGE_MIMES as readonly string[]).includes(mime);
}

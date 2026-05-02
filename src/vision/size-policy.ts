/**
 * Per-provider size policy for vision inputs.
 *
 * Each adapter has different limits for inline image bytes. This module
 * is the single source of truth — adapters consult it before encoding,
 * so an oversized image surfaces a clear error BEFORE it hits the
 * provider's wire format and gets rejected with an opaque 400.
 *
 * Sources (all verified against current vendor docs as of round 63):
 *   - Anthropic: docs.anthropic.com/en/docs/build-with-claude/vision —
 *     5MB per image, 8000×8000 px max, 100 images per request
 *   - OpenAI: platform.openai.com/docs/guides/vision —
 *     20MB per image (Chat Completions), 50MB Files API
 *   - Gemini: ai.google.dev/gemini-api/docs/vision —
 *     20MB inline (inlineData), Files API for >20MB
 *   - Ollama: no formal limit — bounded by model context window
 *
 * QB#3 honest stub: when a media exceeds the policy, the result names
 * the cap and suggests an actionable next step ("install sharp",
 * "use Files API for >20MB", "split into multiple turns").
 */

import type { VisionMime } from "./types.js";

export interface SizePolicy {
  /** Maximum bytes per single image attachment. */
  readonly maxBytesPerImage: number;
  /** Maximum total bytes across all attached media in a single turn. */
  readonly maxBytesPerTurn: number;
  /** Maximum images per turn. */
  readonly maxImagesPerTurn: number;
  /** Maximum pixel dimension on any axis (longer edge). */
  readonly maxDimensionPx: number;
  /** Whether the provider supports a Files API for large attachments. */
  readonly hasFilesApi: boolean;
  /** Subset of VisionMime the provider accepts. */
  readonly acceptedMimes: readonly VisionMime[];
}

const COMMON_IMAGE_MIMES: readonly VisionMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

/**
 * Per-provider policy table. Provider names match the registry.
 * Unknown providers fall through to DEFAULT_POLICY (the conservative
 * "OpenAI-compat" baseline).
 */
const POLICIES: Readonly<Record<string, SizePolicy>> = Object.freeze({
  anthropic: Object.freeze({
    maxBytesPerImage: 5 * 1024 * 1024, // 5 MB
    maxBytesPerTurn: 100 * 5 * 1024 * 1024, // 100 images × 5 MB
    maxImagesPerTurn: 100,
    maxDimensionPx: 8000,
    hasFilesApi: false,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
  openai: Object.freeze({
    maxBytesPerImage: 20 * 1024 * 1024, // 20 MB
    maxBytesPerTurn: 100 * 20 * 1024 * 1024,
    maxImagesPerTurn: 100,
    maxDimensionPx: 4096,
    hasFilesApi: true,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
  codex: Object.freeze({
    maxBytesPerImage: 20 * 1024 * 1024,
    maxBytesPerTurn: 100 * 20 * 1024 * 1024,
    maxImagesPerTurn: 100,
    maxDimensionPx: 4096,
    hasFilesApi: true,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
  gemini: Object.freeze({
    maxBytesPerImage: 20 * 1024 * 1024, // inline; Files API for larger
    maxBytesPerTurn: 100 * 20 * 1024 * 1024,
    maxImagesPerTurn: 100,
    maxDimensionPx: 3072,
    hasFilesApi: true,
    acceptedMimes: [...COMMON_IMAGE_MIMES, "image/heic", "image/heif"] as const,
  }),
  ollama: Object.freeze({
    maxBytesPerImage: 50 * 1024 * 1024, // soft cap; no formal limit
    maxBytesPerTurn: 200 * 1024 * 1024,
    maxImagesPerTurn: 100,
    maxDimensionPx: 4096,
    hasFilesApi: false,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
  huggingface: Object.freeze({
    maxBytesPerImage: 10 * 1024 * 1024, // TGI default
    maxBytesPerTurn: 50 * 1024 * 1024,
    maxImagesPerTurn: 10,
    maxDimensionPx: 2048,
    hasFilesApi: false,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
  openrouter: Object.freeze({
    maxBytesPerImage: 20 * 1024 * 1024,
    maxBytesPerTurn: 100 * 20 * 1024 * 1024,
    maxImagesPerTurn: 100,
    maxDimensionPx: 4096,
    hasFilesApi: false,
    acceptedMimes: COMMON_IMAGE_MIMES,
  }),
});

/**
 * Conservative default for any provider not explicitly mapped above.
 * Mirrors OpenAI's limits — every OpenAI-compat provider should
 * accept at least this much.
 */
const DEFAULT_POLICY: SizePolicy = Object.freeze({
  maxBytesPerImage: 20 * 1024 * 1024,
  maxBytesPerTurn: 100 * 20 * 1024 * 1024,
  maxImagesPerTurn: 100,
  maxDimensionPx: 4096,
  hasFilesApi: false,
  acceptedMimes: COMMON_IMAGE_MIMES,
});

export function getPolicyForProvider(provider: string): SizePolicy {
  return POLICIES[provider] ?? DEFAULT_POLICY;
}

export type PolicyCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: "too_large" | "wrong_mime" | "too_many" | "total_too_large";
      readonly detail: string;
      readonly suggestion?: string;
    };

/** Verify a single VisionInput passes the provider's policy. */
export function checkSinglePolicy(
  provider: string,
  mime: VisionMime,
  sizeBytes: number,
): PolicyCheckResult {
  const policy = getPolicyForProvider(provider);
  if (!policy.acceptedMimes.includes(mime)) {
    return {
      ok: false,
      error: "wrong_mime",
      detail: `provider '${provider}' does not accept ${mime}; accepted: ${policy.acceptedMimes.join(", ")}`,
    };
  }
  if (sizeBytes > policy.maxBytesPerImage) {
    const mb = (sizeBytes / 1024 / 1024).toFixed(1);
    const capMb = (policy.maxBytesPerImage / 1024 / 1024).toFixed(0);
    return {
      ok: false,
      error: "too_large",
      detail: `image is ${mb}MB; '${provider}' caps at ${capMb}MB per image`,
      suggestion: policy.hasFilesApi
        ? `route through ${provider}'s Files API for inputs >${capMb}MB, or resize via sharp`
        : `resize via sharp (npm i sharp), or split the image, or use a different provider`,
    };
  }
  return { ok: true };
}

/** Verify a batch of inputs against the per-turn caps. */
export function checkBatchPolicy(
  provider: string,
  inputs: readonly { readonly mime: VisionMime; readonly sizeBytes: number }[],
): PolicyCheckResult {
  const policy = getPolicyForProvider(provider);
  if (inputs.length > policy.maxImagesPerTurn) {
    return {
      ok: false,
      error: "too_many",
      detail: `${inputs.length} images attached; '${provider}' caps at ${policy.maxImagesPerTurn} per turn`,
    };
  }
  let totalBytes = 0;
  for (const input of inputs) {
    const single = checkSinglePolicy(provider, input.mime, input.sizeBytes);
    if (!single.ok) return single;
    totalBytes += input.sizeBytes;
  }
  if (totalBytes > policy.maxBytesPerTurn) {
    const mb = (totalBytes / 1024 / 1024).toFixed(1);
    const capMb = (policy.maxBytesPerTurn / 1024 / 1024).toFixed(0);
    return {
      ok: false,
      error: "total_too_large",
      detail: `total ${mb}MB across ${inputs.length} images; '${provider}' caps at ${capMb}MB per turn`,
    };
  }
  return { ok: true };
}

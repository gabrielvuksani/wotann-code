/**
 * HuggingFace inference adapter — HONEST STUB.
 *
 * Web research evidence (verified 2026-05-01):
 *   Source: https://huggingface.co/docs/api-inference/quicktour
 *
 *   "You'll need a Hugging Face token to authenticate your requests.
 *    Create one by visiting your token settings and generating a
 *    fine-grained token with 'Make calls to Inference Providers'
 *    permissions."
 *
 *   Every documented path — InferenceClient, OpenAI-compat at
 *   router.huggingface.co/v1, raw HTTP — REQUIRES a Bearer token from
 *   `process.env.HF_TOKEN`. There is NO truly anonymous (no-signup,
 *   no-token) HuggingFace inference tier in 2026.
 *
 *   The "free tier" mentioned in the docs is "free with signup" — you
 *   get monthly credits but you still need an `hf_*` token.
 *
 * QB#3 honest stub policy: rather than fabricate a fake endpoint that
 * returns errors, this adapter is a NAMED no-op. `isAnonymouslyAvailable`
 * always returns false, `query` immediately yields a single error chunk
 * with a documented reason, and `listModels` returns an empty list.
 *
 * The fallback chain detects this and skips it entirely on the public
 * (no-key) path. If a future change makes some HF path truly anonymous,
 * flip `isAnonymouslyAvailable` to a runtime check and implement query.
 *
 * QB#19 zombie check: this adapter IS wired in
 * src/providers/public-tier/fallback-chain.ts so it's not dead code —
 * it's deliberately gated.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";

export const HUGGINGFACE_DOCS_URL = "https://huggingface.co/docs/api-inference/quicktour" as const;

export const HUGGINGFACE_FREE_CAPABILITIES: ProviderCapabilities = {
  supportsComputerUse: false,
  supportsToolCalling: false,
  supportsVision: false,
  supportsStreaming: false,
  supportsThinking: false,
  maxContextWindow: 0, // intentional — no anonymous tier
};

/**
 * Whether HuggingFace currently exposes a no-token inference path.
 * Always returns false in 2026 per the official docs cited above.
 *
 * This is exported so tests can document the current state and so
 * future PRs can flip a single bool when HF policy changes.
 */
export function isHuggingFaceAnonymouslyAvailable(): boolean {
  return false;
}

interface HuggingFaceFreeDeps {
  // Reserved for future use when an anonymous tier appears. Kept in
  // the signature so callers don't have to refactor on day-1 of HF
  // policy change.
  readonly _unused?: never;
}

/**
 * Always-fail adapter. Documents WHY in the error message rather than
 * silently failing — gives users an actionable next step (sign up at
 * huggingface.co and pass HF_TOKEN).
 */
export function createHuggingFaceFreeAdapter(_deps: HuggingFaceFreeDeps = {}): PublicTierAdapter {
  async function* query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    yield {
      type: "error",
      content:
        "huggingface-free: no anonymous tier — HuggingFace inference requires HF_TOKEN " +
        "(create at huggingface.co/settings/tokens, then re-run wotann)",
      // Mark as rate_limited so the chain falls through to the next
      // adapter without surfacing a confusing auth error to the user.
      // This is HONEST: the real reason is "no anonymous tier" which
      // is documented in `content` above.
      code: "rate_limited",
      provider: "public",
      ...(options.model !== undefined ? { model: options.model } : {}),
      stopReason: "error",
    };
  }

  async function listModels(): Promise<readonly string[]> {
    return [];
  }

  return {
    id: "huggingface-free",
    // Lowest priority — only ever consulted as a documentation breadcrumb.
    priority: 100,
    capabilities: HUGGINGFACE_FREE_CAPABILITIES,
    query,
    listModels,
  };
}

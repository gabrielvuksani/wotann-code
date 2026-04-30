/**
 * Provider-specific header injection.
 *
 * When extended context is enabled, some providers require beta headers.
 * This module centralizes header management across all providers.
 */

import { isExtendedContextEnabled } from "../context/limits.js";

// ─── Single source of truth: Anthropic API version ──────────────
//
// Round 9 audit found 7 sites hardcoding `anthropic-version: "2023-06-01"`
// across discovery / model-listing / cost-prediction code, and one site
// (this file's `getAnthropicHeaders`) using the newer `"2024-10-22"` for
// the Messages API. They drifted independently — when 2026's API version
// ships, every one of those 7 sites would need editing.
//
// **Two constants, two purposes**:
//
// `ANTHROPIC_API_VERSION_LISTING` — the "stable / forever" version used
// for read-only catalogue endpoints (`/v1/models`, etc.) where backward
// compatibility is Anthropic's explicit promise. `2023-06-01` works for
// these endpoints today and is unlikely to be deprecated.
//
// `ANTHROPIC_API_VERSION_MESSAGES` — the active version for the Messages
// API (`/v1/messages`) where prompt caching, extended thinking, and
// other betas are pinned. Bumping this requires a coordinated review
// because beta headers depend on the version.
//
// Migrating a site: replace the literal string with the appropriate
// import. New API integrations should default to `LISTING` for
// discovery and `MESSAGES` for inference.
export const ANTHROPIC_API_VERSION_LISTING = "2023-06-01";
export const ANTHROPIC_API_VERSION_MESSAGES = "2024-10-22";

export interface ProviderHeaders {
  readonly headers: Record<string, string>;
  readonly queryParams?: Record<string, string>;
}

/**
 * Get provider-specific headers for API calls.
 * Injects beta headers, extended context flags, etc.
 */
export function getProviderHeaders(
  provider: string,
  model: string,
  options?: { enableExtendedContext?: boolean },
): ProviderHeaders {
  const extendedContext =
    options?.enableExtendedContext ?? isExtendedContextEnabled(provider, model);

  switch (provider) {
    case "anthropic":
      return getAnthropicHeaders(model, extendedContext);
    case "openai":
      return getOpenAIHeaders(model, extendedContext);
    case "gemini":
      return getGeminiHeaders(model);
    default:
      return { headers: {} };
  }
}

function getAnthropicHeaders(model: string, extendedContext: boolean): ProviderHeaders {
  const headers: Record<string, string> = {
    "anthropic-version": ANTHROPIC_API_VERSION_MESSAGES,
  };

  // Extended context beta header for Opus 4.6 and Sonnet 4.6
  if (extendedContext && (model.includes("opus") || model.includes("sonnet"))) {
    headers["anthropic-beta"] = "extended-context-2025-04-01";
  }

  // Extended thinking is always enabled for capable models
  if (model.includes("opus") || model.includes("sonnet")) {
    const existingBeta = headers["anthropic-beta"] ?? "";
    const thinkingBeta = "extended-thinking-2025-01-24";
    headers["anthropic-beta"] = existingBeta ? `${existingBeta},${thinkingBeta}` : thinkingBeta;
  }

  // Prompt caching beta
  if (model.includes("opus") || model.includes("sonnet") || model.includes("haiku")) {
    const existingBeta = headers["anthropic-beta"] ?? "";
    const cachingBeta = "prompt-caching-2024-07-31";
    headers["anthropic-beta"] = existingBeta ? `${existingBeta},${cachingBeta}` : cachingBeta;
  }

  return { headers };
}

function getOpenAIHeaders(model: string, _extendedContext: boolean): ProviderHeaders {
  // `_extendedContext` arg is required by the common header-getter
  // signature (Anthropic also takes it and uses it to decide whether
  // to inject the extended-context beta). OpenAI doesn't need a beta
  // header for GPT-5.4's 1M context — it's default. Kept as `_`-
  // prefixed so signature symmetry holds across providers.
  const headers: Record<string, string> = {};

  // Structured output requires a beta header on some GPT-5 endpoints.
  if (model.includes("gpt-5")) {
    headers["OpenAI-Beta"] = "assistants=v2";
  }

  return { headers };
}

function getGeminiHeaders(model: string): ProviderHeaders {
  // Google Gemini uses API version in the URL, not headers
  return {
    headers: {},
    queryParams: {
      model: model,
    },
  };
}

/**
 * Build the full API URL with any provider-specific modifications.
 */
export function buildProviderUrl(baseUrl: string, provider: string, model: string): string {
  switch (provider) {
    case "anthropic":
      return `${baseUrl}/v1/messages`;
    case "openai":
      return `${baseUrl}/v1/chat/completions`;
    case "gemini":
      return `${baseUrl}/v1beta/models/${model}:generateContent`;
    default:
      return baseUrl;
  }
}

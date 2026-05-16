/**
 * Public-tier fallback chain.
 *
 * Pure-function fallback orchestrator over the public-tier adapter list.
 * The chain is ordered by adapter `priority` (ascending — Pollinations
 * runs first, AI Horde second, HuggingFace stub last).
 *
 * Behavior:
 *   - Iterate adapters in priority order.
 *   - For each adapter, attempt the query.
 *   - If the FIRST chunk is `error` with `code === "rate_limited"`, fall
 *     through to the next adapter. Treat 5xx-class errors that surface
 *     as `code:"rate_limited"` (Horde queue full, etc.) the same way.
 *   - If the first chunk is text/tool_use/thinking/done — that adapter
 *     "won" the call. Stream all of its chunks through unchanged.
 *   - If ALL adapters fall through, yield a final synthetic error chunk
 *     documenting which adapters were tried.
 *
 * QB#7 per-call state: every call gets fresh iteration state. No
 * module-global mutable state. The chain is constructed once and
 * re-used immutably.
 *
 * QB#19 zombie check: this module is wired into
 * src/providers/registry.ts in the `case "public":` arm.
 */

import type { StreamChunk, UnifiedQueryOptions, ProviderCapabilities } from "../types.js";
import type { PublicTierAdapter } from "./pollinations.js";
import { createPollinationsAdapter } from "./pollinations.js";
import { createLlm7Adapter } from "./llm7.js";
import { createOvhCloudAdapter } from "./ovhcloud.js";
import { createHordeAdapter } from "./horde.js";
import { createOpenCodeZenAdapter } from "./opencode-zen.js";
import {
  createHuggingFaceFreeAdapter,
  isHuggingFaceAnonymouslyAvailable,
} from "./huggingface-free.js";

export interface PublicTierFallbackChain {
  readonly adapters: readonly PublicTierAdapter[];
  readonly capabilities: ProviderCapabilities;
  query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk>;
  listModels(): Promise<readonly string[]>;
}

interface BuildOptions {
  readonly adapters?: readonly PublicTierAdapter[];
}

/**
 * Build the default chain by priority:
 *   10 Pollinations  — fast small model (GPT-OSS 20B), 1 req / 15 sec
 *   20 LLM7.io       — 30 RPM anon, vision (GLM-4.6V), code (Codestral)
 *   25 OpenCode Zen  — 4 free models (deepseek-v4-flash-free, etc.),
 *                       Bearer-public anonymous, ~1 req/sec/IP
 *   30 OVHcloud      — Llama 3.3 70B, GPT-OSS 120B, Qwen2.5-VL 72B; 2 RPM/IP
 *   50 AI Horde      — uncensored fallback (worst latency, best variety)
 *   ?? HuggingFace stub — only if anonymously available (currently not)
 *
 * Round 63 turn-23: added LLM7 + OVHcloud per the no-login-cloud
 * research brief.
 * 2026-05-16: added OpenCode Zen after the 2026-05-16 audit settled
 * the anonymous-access question — server-side `Bearer public` is
 * normalised to no-key + IP limiter for `*-free` model ids
 * (verified via curl probes + reading sst/opencode source). The
 * older `opencode-zen-research.ts` file (verified 2026-05-01) read
 * the paid docs and concluded no anonymous tier existed; this
 * priority slot is the correction.
 *
 * Filters out adapters that flag themselves unavailable (the HF stub
 * advertises `isAnonymouslyAvailable === false` so it's effectively
 * skipped on the live path; we still keep it in `adapters` so callers
 * can introspect for documentation).
 */
export function buildDefaultPublicTierChain(): readonly PublicTierAdapter[] {
  const chain: PublicTierAdapter[] = [
    createPollinationsAdapter(),
    createLlm7Adapter(),
    createOpenCodeZenAdapter(),
    createOvhCloudAdapter(),
    createHordeAdapter(),
  ];
  // HuggingFace stub: keep in the chain ONLY when an anonymous tier
  // exists. As of 2026-05-01 it never does, so the stub is skipped.
  if (isHuggingFaceAnonymouslyAvailable()) {
    chain.push(createHuggingFaceFreeAdapter());
  }
  // Stable sort by priority — same-priority adapters keep insertion
  // order. Avoids future regressions when adapters are added.
  return chain.slice().sort((a, b) => a.priority - b.priority);
}

/**
 * Compute a UNION of capabilities — the chain advertises any capability
 * that ANY participating adapter supports. The model-router uses this
 * to decide whether to route a tool-call to public; that's correct
 * because Pollinations supports tools even though Horde doesn't.
 */
function unionCapabilities(adapters: readonly PublicTierAdapter[]): ProviderCapabilities {
  if (adapters.length === 0) {
    return {
      supportsComputerUse: false,
      supportsToolCalling: false,
      supportsVision: false,
      supportsStreaming: false,
      supportsThinking: false,
      maxContextWindow: 0,
    };
  }
  return {
    supportsComputerUse: adapters.some((a) => a.capabilities.supportsComputerUse),
    supportsToolCalling: adapters.some((a) => a.capabilities.supportsToolCalling),
    supportsVision: adapters.some((a) => a.capabilities.supportsVision),
    supportsStreaming: adapters.some((a) => a.capabilities.supportsStreaming),
    supportsThinking: adapters.some((a) => a.capabilities.supportsThinking),
    maxContextWindow: Math.max(...adapters.map((a) => a.capabilities.maxContextWindow)),
  };
}

/**
 * Whether the first chunk says "fall through to the next adapter".
 * Rate-limit and 5xx-as-rate-limit errors fall through; auth/format
 * errors do NOT fall through (they're surfaced as-is so the user gets
 * an actionable message instead of confusing cascading attempts).
 */
function shouldFallThrough(chunk: StreamChunk): boolean {
  return chunk.type === "error" && chunk.code === "rate_limited";
}

export function createPublicTierFallbackChain(options: BuildOptions = {}): PublicTierFallbackChain {
  // Always sort by priority ascending. buildDefaultPublicTierChain
  // already returns sorted, but a caller-supplied list may not be —
  // sorting here keeps the contract uniform.
  const provided = options.adapters ?? buildDefaultPublicTierChain();
  const adapters = provided.slice().sort((a, b) => a.priority - b.priority);
  const capabilities = unionCapabilities(adapters);

  async function* query(queryOptions: UnifiedQueryOptions): AsyncGenerator<StreamChunk> {
    const triedIds: string[] = [];
    const errors: string[] = [];

    for (const adapter of adapters) {
      triedIds.push(adapter.id);
      const stream = adapter.query(queryOptions);
      const firstResult = await stream.next();
      if (firstResult.done) {
        // Adapter ended without a chunk — treat as fall-through.
        errors.push(`${adapter.id}: empty stream`);
        continue;
      }
      const firstChunk = firstResult.value;
      if (shouldFallThrough(firstChunk)) {
        errors.push(`${adapter.id}: ${firstChunk.content}`);
        continue;
      }
      // Adapter "won" — stream the first chunk and remaining chunks.
      yield firstChunk;
      for await (const chunk of stream) {
        yield chunk;
      }
      return;
    }

    // All adapters fell through. Synthesise a final actionable error.
    // Format preserves the legacy "Free public tier rate-limit" prefix
    // and the ANTHROPIC_API_KEY/Ollama guidance the previous one-adapter
    // implementation surfaced — that string is asserted by user-facing
    // tests and `wotann doctor` parses it. Then appends the multi-
    // adapter chain detail for ops debugging.
    yield {
      type: "error",
      content:
        `Free public tier rate-limit hit. All anonymous endpoints exhausted ` +
        `(tried: ${triedIds.join(", ")}). Set ANTHROPIC_API_KEY, GROQ_API_KEY, ` +
        `or install Ollama for higher limits — see \`wotann doctor\`. ` +
        `Details: ${errors.join("; ")}`,
      code: "rate_limited",
      provider: "public",
      ...(queryOptions.model !== undefined ? { model: queryOptions.model } : {}),
      stopReason: "error",
    };
  }

  async function listModels(): Promise<readonly string[]> {
    const all = await Promise.all(adapters.map((a) => a.listModels()));
    const combined = new Set<string>();
    for (const list of all) {
      for (const model of list) combined.add(model);
    }
    return Array.from(combined);
  }

  return { adapters, capabilities, query, listModels };
}

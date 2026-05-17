/**
 * Provider-specific types for the multi-provider engine.
 */

import type { ProviderName, TransportType, AgentMessage } from "../core/types.js";
import type { LLMFlowName } from "../intelligence/llm-flows.js";

export interface ProviderCapabilities {
  readonly supportsComputerUse: boolean;
  readonly supportsToolCalling: boolean;
  readonly supportsVision: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsThinking: boolean;
  readonly maxContextWindow: number;
}

/**
 * Wire-level reasoning effort knob — provider-agnostic. Each adapter
 * translates this into its native shape:
 *
 *   - Codex Responses API:   `reasoning: { effort }` (low/medium/high/xhigh)
 *   - OpenAI Chat Completions (gpt-5/o-series): `reasoning_effort`
 *   - Anthropic Messages API: `thinking: { type, budget_tokens }`
 *
 * Without this hint the SERVER picks the default — for codex/gpt-5.5
 * that's `xhigh` (per the official codex CLI logs at
 * `~/.codex/log/codex-tui.log`), which makes a 5-word prompt take 75s.
 * Surface it as a real wire-level knob so the user's `/thinking`
 * setting actually changes inference time.
 *
 * Values mirror runtime's `ThinkingEffort` so no translation needed.
 * `low` is the agnostic default for conversational prompts.
 */
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface UnifiedQueryOptions {
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly messages?: readonly AgentMessage[];
  readonly model?: string;
  readonly authToken?: string;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly stream?: boolean;
  readonly tools?: readonly ToolSchema[];
  /**
   * Reasoning-effort hint for reasoning-tier models. See `ReasoningEffort`
   * docs above. Adapters that don't support reasoning ignore this field.
   * When omitted, the server's default is used (often `high`/`xhigh`),
   * which is why `low` should be set explicitly for conversational use.
   */
  readonly reasoningEffort?: ReasoningEffort;
  /** TurboQuant KV cache compression params for Ollama (injected by runtime). */
  readonly ollamaParams?: {
    readonly numCtx: number;
    readonly kvCacheType: string;
    readonly flashAttention: boolean;
  };
  /**
   * Per-query Gemini native-tool overrides. Each flag wins over the
   * adapter-level default set at createGeminiNativeAdapter() time, so
   * one query can turn off web search (for deterministic output) or
   * turn on url_context (when the prompt references URLs the model
   * should fetch). Non-Gemini adapters ignore this field — it's
   * additive and optional so callers can route the same
   * UnifiedQueryOptions to any provider without branching.
   */
  readonly geminiTools?: {
    readonly webSearch?: boolean;
    readonly codeExecution?: boolean;
    readonly urlContext?: boolean;
  };
  /**
   * LLMFlow tag — tells the cost-tracker WHAT this call did, not just
   * which provider/model. Resurrected from Round 26 (commit 2d5256e):
   * the registry shipped without thread-through, leaving every span
   * indexed only by `provider`. Threading `flow` through here lets
   * dashboards group cost / latency by AGENT INTENT (chat vs critic
   * vs memory vs architect-plan).
   *
   * QB #3 honest stub: leave this field UNDEFINED (the cost-tracker
   * defaults to `UNTAGGED_INVOKE` rather than fabricating a flow that
   * doesn't fit). Counts of UNTAGGED_INVOKE in the cost-tracker are
   * the leading indicator of where the next thread-through should
   * land. QB #7: per-call state, never module-global.
   */
  readonly flow?: LLMFlowName;
  /**
   * Optional vision/multimodal inputs to attach to the FINAL user
   * prompt of this query. Adapters whose `capabilities.supportsVision`
   * is `true` MUST encode `media` into their provider's image-input
   * wire format. Adapters whose `supportsVision` is `false` MUST either
   * yield a `vision_unsupported` error chunk or fall back to OCR-text
   * injection when `fallbackOnNonVision === true` — never silent drop.
   *
   * Round 63 v1: image only (PNG, JPEG, WebP, GIF, HEIC). Video keyframes
   * + audio land in v2. See src/vision/ for the ingest pipeline.
   *
   * Additive — every existing adapter compiles unchanged because the
   * field is optional. Vision-capable adapters consume it via per-adapter
   * `encodeMedia()` helpers (Anthropic uses `image` source.base64 blocks,
   * OpenAI uses `input_image` data-URL parts, Gemini uses `inlineData`,
   * Ollama uses `images:[]` outside content).
   */
  readonly media?: readonly import("../vision/types.js").VisionInput[];
  /**
   * Round 64 — adapter-layer mirror of `WotannQueryOptions.images`. Raw
   * base64 image strings (or data URLs) attached at the CLI surface. The
   * runtime normalises `images` into `media` via `vision/ingest.fromBuffer`
   * before reaching the adapter, so adapters SHOULD prefer `media` for
   * wire encoding. This field is retained additively so any future adapter
   * (e.g. an Ollama-only fast path) can read raw base64 without
   * re-encoding through `VisionInput`. Existing adapters compile unchanged
   * because the field is optional.
   *
   * QB #1 (immutability): readonly. QB #3 (honest default): undefined.
   */
  readonly images?: readonly string[];
  /**
   * When true, non-vision adapters degrade to OCR-text injection of any
   * `media` instead of erroring. Default false to keep failures loud
   * (QB #3 honest stub). Runtime sets this `true` for surfaces where the
   * user explicitly asked for "best effort" (e.g. CLI/TUI), and `false`
   * for internal pipelines where loud failure is required.
   */
  readonly fallbackOnNonVision?: boolean;
}

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

/**
 * Reason the model stopped generating. Normalised across providers so
 * downstream code (autonomous loops, tool executors, UI) can key off a single
 * vocabulary. Added by S1-27 alongside the tool-serialization fix — without
 * it there's no way to distinguish "stop because natural end" from "stop
 * because the model requested a tool call".
 *
 * Provider mappings:
 *   Anthropic:     end_turn → "stop", tool_use → "tool_calls",
 *                   max_tokens → "max_tokens", stop_sequence → "stop"
 *   OpenAI/compat: stop → "stop", tool_calls/function_call → "tool_calls",
 *                   length → "max_tokens", content_filter → "content_filter"
 *   Codex:         similar to OpenAI
 *   Ollama:        stop → "stop"; tool_calls inferred from response
 */
export type StopReason = "stop" | "tool_calls" | "max_tokens" | "content_filter" | "error";

export interface StreamChunk {
  readonly type: "text" | "tool_use" | "thinking" | "done" | "error";
  readonly content: string;
  readonly model?: string;
  readonly provider?: ProviderName;
  readonly tokensUsed?: number;
  readonly toolName?: string;
  readonly toolInput?: Record<string, unknown>;
  /**
   * Accumulated thinking transcript attached to the terminal "done" chunk so
   * the runtime can preserve the full reasoning block in conversation history
   * (used by Ollama adapters that emit <think>…</think> segments inline).
   */
  readonly thinking?: string;
  /**
   * Normalised reason the model stopped generating. Present on "done" chunks;
   * "error" chunks set it to "error". See StopReason for the vocabulary.
   */
  readonly stopReason?: StopReason;
  /**
   * Opaque tool call identifier from the provider (OpenAI's call_id / Anthropic's
   * tool_use id). Needed so tool-result messages can reference the originating
   * call when the model makes multiple parallel tool calls in one turn.
   */
  readonly toolCallId?: string;
  /**
   * Structured usage breakdown from the provider's final stream chunk.
   * Present on "done" chunks when the adapter can surface it. Wave 4G:
   * without these split values the cost-tracker falls back to a 50/50
   * split of `tokensUsed` which mis-attributes cost for asymmetric
   * prompts. Populated by Anthropic, OpenAI-compat, Copilot, Codex,
   * Gemini adapters. The sum of input + output may be less than
   * `tokensUsed` when `cacheReadTokens` are reported separately.
   */
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
  };
  /**
   * V9 Wave 6-MM — machine-readable error class.
   * Set by adapters on `error` chunks so downstream code can branch on
   * structured error categories instead of parsing the human-readable
   * `content` string. Currently used for `auth_expired` (mid-stream 401)
   * but reserved for future categories ("rate_limited", "quota_exceeded",
   * etc.) without re-shaping the chunk schema.
   */
  readonly code?: "auth_expired" | "rate_limited" | "quota_exceeded" | "context_overflow";
}

export interface ProviderAdapter {
  readonly id: string;
  readonly name: ProviderName;
  readonly transport: TransportType;
  readonly capabilities: ProviderCapabilities;

  query(options: UnifiedQueryOptions): AsyncGenerator<StreamChunk>;
  listModels(): Promise<readonly string[]>;
  isAvailable(): Promise<boolean>;
}

export interface ProviderHealthScore {
  latencyMs: number;
  avgLatencyMs: number;
  healthy: boolean;
  errorRate: number;
  requestCount: number;
  errorCount: number;
  costPer1kTokens: number;
}

export interface RateLimitState {
  limited: boolean;
  resetAt: Date;
  provider: ProviderName;
  retryAfterMs: number;
}

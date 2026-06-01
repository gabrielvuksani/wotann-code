/**
 * Core type definitions for WOTANN agent harness.
 * Provider-agnostic types shared across the entire system.
 */

// ── Provider Types ──────────────────────────────────────────

/**
 * Provider identifier. Any string keying into PROVIDER_DEFAULTS (or an
 * adapter the registry knows how to construct) is valid. The eight
 * first-class remote providers — anthropic, openai, codex, copilot,
 * openrouter, gemini, huggingface — have dedicated registry cases;
 * every other entry in PROVIDER_DEFAULTS (mistral, deepseek, xai, groq,
 * cerebras, together, fireworks, perplexity, sambanova, vertex, azure,
 * bedrock, anthropic-cli, openai-compat) reaches an adapter through
 * the registry's openai-compat default branch. Local and anonymous
 * compatibility identifiers are filtered before adapter construction.
 */
export type ProviderName = string;

export type TransportType = "anthropic" | "chat_completions" | "codex_responses";

export type BillingType = "subscription" | "api-key" | "free";

export type AuthMethod =
  | "oauth-token"
  // Round 28 — direct subscription token (sk-ant-oat01-*) sent as
  // Authorization: Bearer to api.anthropic.com. Same Anthropic API
  // endpoint as `api-key`, different wire format + required betas
  // (claude-code-20250219, oauth-2025-04-20, etc.). Routes the
  // user's claude.ai subscription quota. POLICY-FRAGILE — Anthropic
  // can tighten / loosen acceptance; if 401s start surfacing, fall
  // back to `oauth-token` (spawn-CLI) which the binary owns end-to-
  // end.
  | "subscription-direct"
  | "api-key"
  | "codex-jwt"
  | "github-pat"
  | "local"
  | "azure-ad"
  | "aws-iam"
  | "gcp-sa";

export interface ProviderAuth {
  readonly provider: ProviderName;
  readonly method: AuthMethod;
  readonly token: string;
  readonly billing: BillingType;
  readonly label?: string;
  readonly priority?: number;
  readonly transport?: TransportType;
  readonly models: readonly string[];
  readonly subscription?: string;
}

export interface ProviderStatus {
  readonly provider: ProviderName;
  readonly available: boolean;
  readonly authMethod: AuthMethod;
  readonly billing: BillingType;
  readonly models: readonly string[];
  readonly label: string;
  readonly error?: string;
}

// ── Model Router Types ──────────────────────────────────────

export type ModelTier = 0 | 1 | 2 | 3 | 4;

export interface RoutingDecision {
  readonly tier: ModelTier;
  readonly provider: ProviderName;
  readonly model: string;
  readonly cost: number;
  readonly method?: "wasm";
}

export type TaskCategory =
  | "utility"
  | "classify"
  | "code"
  | "plan"
  | "review"
  | "vision"
  | "computer-use";

export interface TaskDescriptor {
  readonly category: TaskCategory;
  readonly requiresComputerUse: boolean;
  readonly requiresVision: boolean;
  readonly estimatedTokens: number;
  readonly priority: "latency" | "balanced" | "quality" | "cost";
}

// ── Agent Types ─────────────────────────────────────────────

export type RiskLevel = "low" | "medium" | "high";

export interface AgentMessage {
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly content: string;
  readonly attachments?: readonly AgentMessageAttachment[];
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly model?: string;
  readonly provider?: ProviderName;
  readonly tokensUsed?: number;
  readonly cost?: number;
  /** Stable identifier for O(1) lookup via the runtime's message index. */
  readonly id?: string;
}

export interface AgentMessageAttachment {
  readonly kind: "image" | "file";
  readonly path: string;
  readonly dataUri?: string;
}

export interface WotannQueryOptions {
  readonly prompt: string;
  /**
   * Provenance classification for the primary prompt. The runtime always
   * registers prompt ingress before dispatch. Callers that omit this field
   * are treated conservatively as untrusted inbound messages.
   */
  readonly taintSource?: {
    readonly kind: "user-input" | "inbound-message" | "tool-output";
    readonly integrity: "trusted" | "unknown" | "untrusted";
    readonly confidentiality?: "public" | "private";
  };
  readonly context?: readonly AgentMessage[];
  readonly systemPrompt?: string;
  readonly model?: string;
  readonly provider?: ProviderName;
  /**
   * When true, AgentBridge may cascade from the selected/routed provider
   * to the normal fallback chain. Default is false when `provider` is
   * explicitly set, and true for auto-routed calls. This keeps a user's
   * TUI provider pick sticky: selecting `codex` must not silently move a
   * failed turn to `anthropic`.
   */
  readonly allowProviderFallback?: boolean;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly tools?: readonly ToolDefinition[];
  /**
   * Wire-level reasoning-effort hint, mirrored from
   * `UnifiedQueryOptions.reasoningEffort`. The runtime sets this from
   * its `thinkingEffort` setting so adapters can translate to their
   * native shape (codex `reasoning.effort`, anthropic `thinking.budget_tokens`,
   * openai-compat `reasoning_effort`). See `ReasoningEffort` in
   * `src/providers/types.ts`. Without it adapters fall back to the
   * server default — for codex/gpt-5.5 that's `xhigh`, which makes
   * trivial prompts take 60–90s.
   */
  readonly reasoningEffort?: import("../providers/types.js").ReasoningEffort;
  /** TurboQuant KV cache compression params for Ollama local models. */
  readonly ollamaParams?: {
    readonly numCtx: number;
    readonly kvCacheType: string;
    readonly flashAttention: boolean;
  };
  /**
   * Phase-13 wire: task-class tag. When set to "tau-bench-retail" or
   * "tau-bench-airline", the runtime prepends the built-in τ-bench
   * policy document to the system prompt via policy-injector. Other
   * strings are passed through unchanged (future task-type routing).
   */
  readonly taskClass?: "tau-bench-retail" | "tau-bench-airline" | string;
  /**
   * LLMFlow tag — describes the AGENT INTENT of this query so the
   * cost-tracker can group spans by purpose, not just by provider.
   *
   * Resurrected from Round 26 (commit 2d5256e): `LLMFlow` registry
   * shipped without thread-through. Adding the field here threads
   * flow from the runtime caller -> bridge.query() -> provider adapter
   * -> cost-tracker.record(), so observability dashboards can answer
   * "what fraction of cost goes to context-compression vs primary
   * chat vs critic review?".
   *
   * Honest default (QB #3): undefined. The runtime fills in
   * CHAT_RESPONSE for primary chat; specialised callers
   * (architect, critic, memory) override with their own tag.
   */
  readonly flow?: import("../intelligence/llm-flows.js").LLMFlowName;
  /**
   * Round 63 turn-23 — vision/multimodal media inputs. Threading
   * audit finding H3: the four major adapters (anthropic / openai-
   * compat / gemini-native / ollama) consume `options.media` from
   * UnifiedQueryOptions, but the runtime's public `query()` was
   * never accepting media so callers couldn't forward images at all.
   *
   * Each VisionInput is a pre-ingested image/video frame with a
   * normalized base64 data URL + mime + bytes count. Build via
   * `src/vision/ingest.ts` (fromBuffer/fromPath/fromDataUrl) before
   * calling — `WotannQueryOptions` does NOT accept raw paths to
   * keep this layer transport-agnostic.
   *
   * Honest default (QB #3): undefined → adapters operate text-only.
   */
  readonly media?: readonly import("../vision/types.js").VisionInput[];
  /**
   * Round 64 — CLI surface image-attach. Raw base64-encoded image payloads
   * (PNG, JPEG, WebP, or GIF). Accepts either a bare base64 string OR a
   * `data:image/<mime>;base64,...` data URL — the runtime strips the prefix
   * before decoding. Bridges the gap audited in
   * `wotann-deferred-queue-2026-05-17`: the daemon `chat.send` RPC already
   * accepted `images:[]`, but `WotannQueryOptions` (and therefore the entire
   * CLI / TUI / programmatic surface) had no field for raw base64 attachments.
   *
   * Each entry is validated via `validateBase64Image` (magic-byte sniff +
   * 20 MB cap). Invalid entries surface as a structured `vision_*` error
   * chunk; the rest of the query proceeds without them so a single
   * malformed paste never poisons the whole turn (QB #6 honest fallback).
   *
   * Internally the runtime converts each valid entry into a `VisionInput`
   * via `vision/ingest.fromBuffer` and concatenates onto `media` (preserving
   * caller-supplied `media` ordering first, then appended images). Vision-
   * capable adapters consume `media`; non-vision adapters degrade per the
   * `fallbackOnNonVision` toggle.
   *
   * QB #1 (immutability): `readonly string[]` so callers can't mutate.
   * QB #7 (per-call state): no module-global cache — the runtime decodes
   * each call independently.
   *
   * Honest default (QB #3): undefined → no attachments.
   */
  readonly images?: readonly string[];
  /**
   * SDK pipe mode: keep the system prompt cache-stable by omitting volatile
   * per-turn sections (retrieved memory, active skill snippets, QMD context,
   * context-budget reminders, reasoning sandwich, override directives).
   */
  readonly excludeDynamicSystemPromptSections?: boolean;
  /**
   * SDK pipe mode structured output contract. The CLI validates the final
   * assistant output against this JSON Schema subset and exits non-zero when
   * the model returns malformed JSON or a shape mismatch.
   */
  readonly jsonSchema?: Readonly<Record<string, unknown>>;
}

// ── Tool Types ──────────────────────────────────────────────

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

// ── Hook Types ──────────────────────────────────────────────

/**
 * All hook events the engine recognises: 31 variants, with 28 wired to
 * real producers and 3 explicitly advisory pending producer owners
 * (`InstructionsLoaded`, `CwdChanged`, `Elicitation`). The lifecycle
 * audit in #142 moved formerly dead-letter variants onto real producers:
 * runtime setup/idling/permission/notification/tool-failure paths,
 * agent-tool subagent start/stop, plan task completion, hook-profile
 * config changes, FileChanged, VerifierGate, and worktree create/remove
 * now dispatch.
 *
 * Rule of thumb: if you are adding a new feature and reach for one of
 * the ADVISORY events, you must ALSO add the producer call site in
 * the same change. Otherwise the event stays dead letter.
 */
export type HookEvent =
  // ── Fired by runtime.ts ──
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolBatch"
  | "ToolResultReceived"
  | "UserPromptSubmit"
  | "UserPromptExpansion"
  | "Stop"
  | "StopFailure"
  | "PreCompact"
  | "PostCompact"
  | "SessionStart"
  | "SessionEnd"
  | "PermissionDenied"
  | "TaskCreated"
  | "TaskCompleted"
  // ── Fired by src/mcp/mcp-server.ts ──
  // mcp_tool — fired when an MCP server tool is invoked, distinguishing
  // from native tools. Lets hook configs apply different policies (auto-
  // approval, audit, redaction) to MCP-sourced tool calls without
  // affecting native PreToolUse semantics. Mirrors Claude Code v2.1.118
  // / V14.43 hook taxonomy. Producer wire is in mcp-server.ts tools/call.
  | "mcp_tool"
  // ── Lifecycle and orchestration producers ──
  | "PostToolUseFailure"
  | "SubagentStop"
  | "Notification"
  | "SubagentStart"
  | "PermissionRequest"
  | "Setup"
  | "TeammateIdle"
  | "InstructionsLoaded" // advisory — prompt engine emits provenance but has no HookEngine dependency
  | "ConfigChange"
  | "FileChanged"
  | "CwdChanged" // advisory — CLI cwd-change producer pending
  | "Elicitation" // advisory — elicitation registry producer pending
  | "WorktreeCreate"
  | "WorktreeRemove"
  // Round 63 / M4 — VerifierEngine surface. Producer wire lives in
  // src/core/runtime.ts in the post-stream verifier block (fires when
  // WOTANN_VERIFIER=1 OR config.enableVerifier is true) immediately
  // after the verdict is appended to verifierHistory. Subscribed
  // plugins receive a payload with `toolInput.verdict` (plain snapshot
  // of AggregateVerdict), `toolInput.decidedAction` (when not bypassed),
  // plus userTask / primaryResponse / sessionId / turnId. Hook errors
  // are caught + warned and never break the verifier's stream. See
  // src/hooks/verifier-gate-helpers.ts for the exact payload shape.
  | "VerifierGate";

export type HookProfile = "minimal" | "standard" | "strict";

// ── Config Types ────────────────────────────────────────────

export interface WotannConfig {
  readonly version: string;
  readonly providers: Partial<Record<ProviderName, ProviderConfig>>;
  readonly hooks: HookConfig;
  readonly memory: MemoryConfig;
  readonly ui: UIConfig;
  readonly daemon: DaemonConfig;
}

export interface ProviderConfig {
  readonly enabled: boolean;
  readonly model?: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly priority?: number;
}

export interface HookConfig {
  readonly profile: HookProfile;
  readonly custom?: readonly string[];
}

export interface MemoryConfig {
  readonly enabled: boolean;
  readonly dbPath?: string;
  readonly maxEntries?: number;
}

export interface UIConfig {
  readonly theme: string;
  readonly panels: readonly string[];
}

export interface DaemonConfig {
  readonly enabled: boolean;
  readonly tickInterval?: number;
  readonly heartbeatPath?: string;
}

// ── Permission Types ────────────────────────────────────────

export type PermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "auto"
  | "bypassPermissions"
  | "dontAsk";

export type PermissionDecision = "allow" | "deny" | "always-allow";

// ── Session Types ───────────────────────────────────────────

export interface SessionState {
  readonly id: string;
  readonly startedAt: Date;
  readonly provider: ProviderName;
  readonly model: string;
  readonly totalTokens: number;
  readonly totalCost: number;
  readonly toolCalls: number;
  readonly messages: readonly AgentMessage[];
  /** When true, conversation is not saved to history, memory is not captured, and learning is skipped */
  readonly incognito: boolean;
  /**
   * Auto-generated conversation title, stamped by TitleMiddleware once the
   * conversation has enough signal. Read by `wotann session list` and the
   * Desktop conversations panel — empty/undefined sessions render their
   * truncated id instead. Persisted by saveSession alongside the rest of
   * the session state.
   */
  readonly title?: string;
}

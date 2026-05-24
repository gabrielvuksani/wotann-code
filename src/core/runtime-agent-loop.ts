/**
 * runAgent — caller-agnostic agent loop (MEGA-2 #43).
 *
 * The agentic control flow (iterate while the model requests tools)
 * historically lived only in the TUI (App.tsx); non-TUI surfaces
 * (daemon / RPC / CLI) hit runtime.query() directly and got one-shot
 * behavior. This module owns that loop so every surface is agentic.
 *
 * `query` and `executeTool` are injected so the loop is unit-testable
 * with real async-generator behavior (no runtime mocking).
 */
import type { AgentMessage, ProviderName, ToolDefinition, WotannQueryOptions } from "./types.js";
import type { StreamChunk } from "../providers/types.js";
import {
  evaluateGuardrails,
  type GuardrailCheck,
  type GuardrailContext,
} from "../guardrails/tripwire.js";
import {
  IntelligenceAmplifier,
  updateDoomLoopState,
  type DoomLoopState,
} from "../intelligence/amplifier.js";

/**
 * Structured loop-control events interleaved with the model's
 * StreamChunks. Discriminated by `kind` (StreamChunk uses `type`),
 * so consumers narrow with `"kind" in ev`. These let a UI consumer
 * (App.tsx, step 3) reset per-iteration streaming state, draw tool
 * breadcrumbs, and feed its watchdog — parity with the old inline
 * loop without re-implementing the control flow.
 */
export interface IterationStartEvent {
  readonly kind: "iteration_start";
  readonly iteration: number;
}
/**
 * Emitted after each tool finishes. The result is NOT in the
 * StreamChunk stream (it goes into the model's context), so a UI
 * consumer needs this to draw the post-execution breadcrumb
 * (App.tsx:5490 `↳ tool → preview`).
 */
export interface ToolResultEvent {
  readonly kind: "tool_result";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly result: string;
}

/**
 * Emitted at an iteration boundary after the loop drained one or more
 * user-side redirects (Hermes Gap 2 — interrupt-and-redirect). UI
 * consumers can render a system bubble showing the redirected text so
 * the user has visual confirmation the directive landed. The redirect
 * is ALREADY appended to context by the loop before this event fires;
 * receivers MUST NOT re-append it themselves.
 */
export interface RedirectReceivedEvent {
  readonly kind: "redirect_received";
  readonly count: number;
  readonly messages: readonly string[];
}

export type RunAgentControlEvent = IterationStartEvent | ToolResultEvent | RedirectReceivedEvent;
export type AgentEvent = StreamChunk | RunAgentControlEvent;

/**
 * Channel for user-side redirects (Hermes Gap 2). The TUI / RPC client
 * pushes messages when the user sends a new directive WHILE the agent
 * is streaming. The runAgent loop drains at each iteration boundary
 * and appends them to context as new user turns, so the model absorbs
 * the directive on the next turn — no context loss, no abort needed.
 *
 * Implementations MUST be safe to call concurrently (push from the
 * UI thread, drain from the loop's async generator).
 */
export interface RedirectChannel {
  /** Drain all pending redirects. Returns empty array when none queued. */
  drain(): readonly string[];
}

/**
 * Default in-memory channel. Pushes are appended to a queue; drain
 * empties the queue atomically. The queue ignores empty-string pushes
 * so an accidental Ctrl+R on an empty composer doesn't inject a blank
 * user turn into the model context.
 */
export class InMemoryRedirectChannel implements RedirectChannel {
  private queue: string[] = [];

  push(message: string): void {
    const trimmed = message.trim();
    if (trimmed.length === 0) return;
    this.queue.push(trimmed);
  }

  drain(): readonly string[] {
    if (this.queue.length === 0) return [];
    const out = this.queue;
    this.queue = [];
    return out;
  }

  /** Snapshot of pending count — for status-bar indicators. Read-only. */
  get pending(): number {
    return this.queue.length;
  }
}

export interface RunAgentOptions {
  readonly prompt: string;
  readonly images?: readonly string[];
  readonly context: readonly AgentMessage[];
  readonly model?: string;
  readonly provider?: ProviderName;
  readonly tools?: readonly ToolDefinition[];
  readonly maxIterations?: number;
  readonly signal?: AbortSignal;
  readonly guardrails?: readonly GuardrailCheck[];
  readonly guardrailContext?: GuardrailContext;
  /**
   * Optional user-redirect channel. When provided, the loop drains
   * pending messages BEFORE each iteration's query and appends them
   * to context as new user turns. Lets the user redirect a streaming
   * agent without losing context (Hermes Gap 2). See
   * {@link InMemoryRedirectChannel} for the default implementation.
   */
  readonly redirectChannel?: RedirectChannel;
  readonly query: (o: WotannQueryOptions) => AsyncGenerator<StreamChunk>;
  readonly executeTool: (name: string, input: Record<string, unknown>) => Promise<string>;
}

export async function* runAgent(opts: RunAgentOptions): AsyncGenerator<AgentEvent> {
  const maxIterations = opts.maxIterations ?? 8;
  const guardrails = opts.guardrails ?? [];
  if (guardrails.length > 0) {
    const inputEvaluation = await evaluateGuardrails(
      guardrails,
      { scope: "input", prompt: opts.prompt },
      opts.guardrailContext,
    );
    if (!inputEvaluation.ok) {
      yield guardrailErrorChunk(inputEvaluation.message);
      return;
    }
  }
  let context: readonly AgentMessage[] = opts.context;
  let iteration = 0;
  let userPromptCommitted = false;
  let doomLoopState: DoomLoopState | undefined;
  const amplifier = opts.model
    ? IntelligenceAmplifier.forModel(opts.model)
    : new IntelligenceAmplifier();

  while (iteration < maxIterations) {
    iteration++;
    yield { kind: "iteration_start", iteration };

    // Hermes Gap 2 — drain user-side redirects BEFORE this iteration's
    // query. Each pending message becomes a new user turn appended to
    // context, so the model sees the directive on its next turn. No
    // abort, no context loss. We emit a `redirect_received` control
    // event so UI consumers can render a system breadcrumb.
    if (opts.redirectChannel !== undefined) {
      const pending = opts.redirectChannel.drain();
      if (pending.length > 0) {
        const next: AgentMessage[] = [...context];
        for (const msg of pending) {
          next.push({ role: "user", content: msg });
        }
        context = next;
        yield { kind: "redirect_received", count: pending.length, messages: pending };
      }
    }

    let fullContent = "";
    let model: string | undefined;
    let provider: ProviderName | undefined;
    const pending: Array<{
      readonly toolName: string;
      readonly toolCallId: string;
      readonly toolInput: Record<string, unknown>;
    }> = [];

    for await (const chunk of opts.query({
      // Subsequent turns use a tiny anchor — the real request is
      // already in `context` (mirrors App.tsx:5321).
      prompt: iteration === 1 ? opts.prompt : "(tool results above — continue)",
      context,
      model: opts.model,
      provider: opts.provider,
      tools: opts.tools,
      ...(iteration === 1 && opts.images !== undefined && opts.images.length > 0
        ? { images: opts.images }
        : {}),
    })) {
      if (opts.signal?.aborted) break;
      if (chunk.type === "text") fullContent += chunk.content;
      if (chunk.model) model = chunk.model;
      if (chunk.provider) provider = chunk.provider;
      if (chunk.type === "tool_use" && chunk.toolName) {
        pending.push({
          toolName: chunk.toolName,
          toolCallId: chunk.toolCallId ?? `tool_${iteration}_${pending.length + 1}`,
          toolInput: (chunk.toolInput ?? {}) as Record<string, unknown>,
        });
      }
      yield chunk;
    }

    const loopSignature = buildLoopSignature(fullContent, pending);
    const loopCheck = updateDoomLoopState(doomLoopState, loopSignature);
    doomLoopState = loopCheck.state;
    if (loopCheck.triggered) {
      yield guardrailErrorChunk(loopCheck.message ?? "Doom-loop detected");
      return;
    }

    // No tools requested (or aborted) → the model is done.
    if (pending.length === 0 || opts.signal?.aborted) {
      const completionIssues = amplifier.verifyCompletion(fullContent, {
        originalTask: opts.prompt,
        strictTypes: true,
      });
      const blockingIssue = completionIssues.find((issue) => issue.severity === "error");
      if (blockingIssue) {
        yield guardrailErrorChunk(`[Pre-completion] ${blockingIssue.message}`);
      }
      return;
    }

    // Grow context in codex round-trip order (assistant text →
    // assistant function_call items → function_call_output items).
    // Mirrors App.tsx:5439-5510; immutable (QB#1).
    const nextContext: AgentMessage[] = [...context];
    if (!userPromptCommitted) {
      nextContext.push({
        role: "user",
        content: opts.prompt,
        model: opts.model,
        provider: opts.provider,
      });
      userPromptCommitted = true;
    }
    if (fullContent.trim()) {
      nextContext.push({ role: "assistant", content: fullContent, model, provider });
    }
    context = [
      ...nextContext,
      ...pending.map((c) => ({
        role: "assistant" as const,
        content: JSON.stringify(c.toolInput ?? {}),
        toolCallId: c.toolCallId,
        toolName: c.toolName,
        model,
        provider,
      })),
    ];
    for (const call of pending) {
      const guardrailResult =
        guardrails.length > 0
          ? await evaluateGuardrails(
              guardrails,
              {
                scope: "tool",
                toolName: call.toolName,
                args: amplifier.correctToolCall(call.toolName, call.toolInput),
              },
              opts.guardrailContext,
            )
          : { ok: true as const, checked: [] };
      const result = guardrailResult.ok
        ? await opts.executeTool(
            call.toolName,
            amplifier.correctToolCall(call.toolName, call.toolInput),
          )
        : `[Guardrail] ${guardrailResult.message}`;
      yield {
        kind: "tool_result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        result,
      };
      context = [
        ...context,
        {
          role: "tool" as const,
          content: result,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
        },
      ];
    }

    function buildLoopSignature(
      content: string,
      pending: ReadonlyArray<{
        readonly toolName: string;
        readonly toolCallId: string;
        readonly toolInput: Record<string, unknown>;
      }>,
    ): string {
      if (pending.length === 0) return `text:${content.trim().slice(0, 160)}`;
      return `tools:${pending
        .map((call) => `${call.toolName}:${JSON.stringify(call.toolInput)}`)
        .join("|")}`;
    }
  }
}

function guardrailErrorChunk(content: string): StreamChunk {
  return {
    type: "error",
    content: `[Guardrail] ${content}`,
    stopReason: "error",
  };
}

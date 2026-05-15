/**
 * TTSR Runner - per-token rule evaluation.
 *
 * The Runner is the PURE LOGIC core of WOTANN's time-traveling
 * streamed rules. It accepts streaming tokens labeled with a
 * StreamContext, buffers them per stream kind, and emits a
 * `TTSRTrigger` whenever a rule's regex matches its scoped buffer.
 *
 * It deliberately does NOT control the stream. It does not abort,
 * does not retry, does not call the orchestrator. The middleware in
 * `src/middleware/ttsr.ts` (which Anthropic / OpenAI / Ollama
 * stream decoders consult) is responsible for converting a trigger
 * into an actual abort + retry decision.
 *
 * That separation is critical: it lets the Runner be tested with
 * zero provider mocking, and lets the orchestrator decide retry
 * semantics (discard vs keep partial, retry once vs fall back to a
 * smaller model, etc.) independently.
 *
 * See:
 *   - oh-my-pi packages/coding-agent/src/export/ttsr.ts          (reference TtsrManager)
 *   - oh-my-pi packages/coding-agent/src/modes/controllers/event-controller.ts:631 (`ttsr_triggered` event consumer)
 */

import type { TTSRRule } from "./ttsr-rule.js";
import {
  matchScope,
  parseScope,
  type ParsedScope,
  type StreamContext,
  type StreamKind,
} from "./ttsr-scope.js";

/**
 * A trigger emitted by `observeToken` when a rule fires.
 *
 * The orchestrator turns this into:
 *   1. stream.abort()
 *   2. retry the model turn with `injectionBody` wrapped in
 *      `<system-reminder>...</system-reminder>` appended to the
 *      previous system prompt
 *   3. on retry success, call `acknowledgeFired(rule.id)` so
 *      one-shot rules do not re-fire on the same session.
 */
export interface TTSRTrigger {
  readonly rule: TTSRRule;
  readonly matchedAt: number;
  readonly matchedText: string;
  readonly context: StreamContext;
  readonly bufferKey: string;
}

/**
 * Snapshot used by tests and by the middleware for diagnostics.
 */
export interface TTSRRunnerState {
  readonly tokenCount: number;
  readonly bufferKeys: readonly string[];
  readonly firedRuleIds: readonly string[];
  readonly registeredRuleIds: readonly string[];
}

export interface TTSRRunnerOptions {
  readonly rules: readonly TTSRRule[];
  /**
   * Maximum buffer size per stream key. When exceeded, the buffer
   * is sliced down to half-window. Default: 32 KiB. Setting to 0
   * disables the cap (use with caution on long turns).
   */
  readonly maxBufferBytes?: number;
}

interface CompiledRule {
  readonly rule: TTSRRule;
  readonly scope: ParsedScope;
}

const DEFAULT_MAX_BUFFER_BYTES = 32 * 1024;

/**
 * Determine the buffer key for a given stream context.
 *
 * - text   -> "text"
 * - thinking -> "thinking"
 * - tool   -> "tool:<name>" or just "tool" if unnamed
 *
 * Keeping buffers isolated per context prevents prose-side matches
 * from bleeding into tool-call buffers and vice versa.
 */
function bufferKeyFor(ctx: StreamContext): string {
  if (ctx.kind === "text") return "text";
  if (ctx.kind === "thinking") return "thinking";
  const tool = ctx.toolName?.trim().toLowerCase();
  return tool ? `tool:${tool}` : "tool";
}

/**
 * Runner instance.
 *
 * - Constructed with a frozen `rules` array (no hot reload by
 *   design - reload by building a new runner).
 * - One instance per session. Reuse across turns is fine; reuse
 *   across sessions is NOT (fire records would leak).
 */
export class TTSRRunner {
  readonly #compiled: readonly CompiledRule[];
  readonly #buffers = new Map<string, string>();
  readonly #fired = new Set<string>();
  readonly #maxBufferBytes: number;
  #tokenCount = 0;

  constructor(opts: TTSRRunnerOptions) {
    if (!opts || !Array.isArray(opts.rules)) {
      throw new Error("TTSRRunner requires a rules array");
    }
    // Defensive copy + pre-parse the scope to avoid re-parsing per token.
    this.#compiled = opts.rules.map((r): CompiledRule => ({ rule: r, scope: parseScope(r.scope) }));
    this.#maxBufferBytes =
      typeof opts.maxBufferBytes === "number" && opts.maxBufferBytes >= 0
        ? opts.maxBufferBytes
        : DEFAULT_MAX_BUFFER_BYTES;
  }

  /**
   * Feed one streamed token (or chunk) labeled with its stream
   * context. Returns a `TTSRTrigger` when ANY rule fires, otherwise
   * `null`.
   *
   * Multiple rules can match in principle; the first match wins to
   * keep the orchestrator wire simple. Callers wanting all matches
   * can call `observeAll` (below).
   */
  observeToken(token: string, ctx: StreamContext): TTSRTrigger | null {
    const all = this.observeAll(token, ctx);
    return all.length > 0 ? (all[0] ?? null) : null;
  }

  /**
   * Same as `observeToken` but returns every matching rule on the
   * combined buffer. Useful when an orchestrator wants to inject
   * multiple system reminders in one retry.
   */
  observeAll(token: string, ctx: StreamContext): readonly TTSRTrigger[] {
    if (typeof token !== "string" || token.length === 0) return [];
    this.#tokenCount++;
    const key = bufferKeyFor(ctx);
    const previous = this.#buffers.get(key) ?? "";
    let buffer = previous + token;

    // Cap buffer size to bound memory + regex work. Keep the most
    // recent half so the suffix the token landed in survives.
    if (this.#maxBufferBytes > 0 && buffer.length > this.#maxBufferBytes) {
      buffer = buffer.slice(-Math.floor(this.#maxBufferBytes / 2));
    }
    this.#buffers.set(key, buffer);

    const triggers: TTSRTrigger[] = [];
    for (const cr of this.#compiled) {
      // One-shot enforcement: never re-fire.
      if ((cr.rule.oneShot ?? true) && this.#fired.has(cr.rule.id)) continue;
      if (!cr.scope.reachable) continue;
      if (!matchScope(cr.scope, ctx)) continue;

      const matched = buffer.match(cr.rule.condition);
      if (!matched || matched[0] === undefined) continue;

      triggers.push({
        rule: cr.rule,
        matchedAt: this.#tokenCount,
        matchedText: matched[0],
        context: ctx,
        bufferKey: key,
      });
    }

    return triggers;
  }

  /**
   * Notify the runner that the orchestrator processed the trigger
   * for `ruleId`. After this call, one-shot rules stop firing for
   * the rest of the session.
   *
   * Non-one-shot rules are unaffected.
   *
   * Safe to call repeatedly with the same id (idempotent).
   */
  acknowledgeFired(ruleId: string): void {
    if (typeof ruleId !== "string" || ruleId.length === 0) return;
    this.#fired.add(ruleId);
  }

  /**
   * Build the injection body the orchestrator should hand back to
   * the model as a system reminder.
   *
   * Currently just `trigger.rule.body`, but kept as a method so we
   * can later add metadata (matched text, file path, etc.) without
   * changing the orchestrator wire.
   */
  getInjectionBody(trigger: TTSRTrigger): string {
    return trigger.rule.body;
  }

  /**
   * Clear all per-turn buffers. Call between turns so cross-turn
   * matches do not leak. Does NOT clear the one-shot fired set -
   * one-shot is per-session.
   */
  resetBuffers(): void {
    this.#buffers.clear();
    this.#tokenCount = 0;
  }

  /**
   * Clear EVERYTHING for a new session: buffers AND fired records.
   * The runner becomes equivalent to a freshly constructed one.
   */
  reset(): void {
    this.#buffers.clear();
    this.#fired.clear();
    this.#tokenCount = 0;
  }

  /** Inspect runner state. Used by middleware diagnostics + tests. */
  getState(): TTSRRunnerState {
    return {
      tokenCount: this.#tokenCount,
      bufferKeys: Array.from(this.#buffers.keys()),
      firedRuleIds: Array.from(this.#fired),
      registeredRuleIds: this.#compiled.map((c) => c.rule.id),
    };
  }

  /** Has this rule already fired (and been acknowledged) this session? */
  hasFired(ruleId: string): boolean {
    return this.#fired.has(ruleId);
  }

  /**
   * Convenience: peek the buffer for a stream key. Returns empty
   * string when nothing has been buffered yet. Read-only.
   */
  peekBuffer(kindOrKey: StreamKind | string, toolName?: string): string {
    const key =
      kindOrKey === "text" || kindOrKey === "thinking"
        ? kindOrKey
        : kindOrKey === "tool"
          ? toolName
            ? `tool:${toolName.toLowerCase()}`
            : "tool"
          : kindOrKey;
    return this.#buffers.get(key) ?? "";
  }
}

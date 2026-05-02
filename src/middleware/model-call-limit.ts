/**
 * ModelCallLimitMiddleware — per-session cap on the number of model calls
 * the agent can make before forcing a stop.
 *
 * Ported from open-swe (langchain-ai/open-swe) — concept ModelCallLimit
 * middleware that prevents runaway agent loops from exhausting an
 * organisation's API budget. The original Python middleware uses a
 * langgraph "interrupt" to surface the limit; here we surface a clear
 * follow-up message + an optional async hook callback so the runtime
 * can fan-out a UI notification or fire a hook event without this
 * module owning either subsystem.
 *
 * Per-session counter: every state lives keyed by `ctx.sessionId`. No
 * module-globals (Quality Bar #7).
 *
 * Reset semantics: callers invoke `resetSession(sessionId)` when the
 * session ends. The runtime owns SessionEnd dispatching — this module
 * exposes the hook so it can be wired without touching `runtime.ts`.
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";

// ── Types ───────────────────────────────────────────────────

export interface ModelCallLimitConfig {
  /** Maximum allowed model calls per session (default: 60). */
  readonly maxCalls: number;
  /**
   * Optional callback fired exactly once when a session crosses the limit.
   * Receives the session ID and current call count. Errors thrown inside
   * the callback are swallowed so they cannot break the agent turn.
   */
  readonly onLimitReached?: (event: ModelCallLimitEvent) => void | Promise<void>;
  /**
   * Optional user-facing notification callback. Same fire-once semantics.
   */
  readonly onUserNotify?: (event: ModelCallLimitEvent) => void | Promise<void>;
}

export interface ModelCallLimitEvent {
  readonly sessionId: string;
  readonly currentCount: number;
  readonly maxCalls: number;
  readonly hookEventName: "model_call_limit_reached";
}

export interface ModelCallLimitStats {
  readonly totalSessions: number;
  readonly totalCalls: number;
  readonly totalLimitsReached: number;
}

export const DEFAULT_MODEL_CALL_LIMIT_CONFIG: ModelCallLimitConfig = {
  maxCalls: 60,
};

interface SessionState {
  readonly count: number;
  readonly limitFired: boolean;
}

// ── Class ───────────────────────────────────────────────────

export class ModelCallLimitMiddleware {
  private readonly config: ModelCallLimitConfig;
  private readonly sessions = new Map<string, SessionState>();
  private totalCalls = 0;
  private totalLimitsReached = 0;

  constructor(config?: Partial<ModelCallLimitConfig>) {
    this.config = { ...DEFAULT_MODEL_CALL_LIMIT_CONFIG, ...config };
    if (this.config.maxCalls <= 0) {
      throw new Error(
        `ModelCallLimitMiddleware: maxCalls must be > 0 (got ${this.config.maxCalls})`,
      );
    }
  }

  /**
   * Increment the per-session counter and return whether the limit has
   * been crossed for the FIRST time. The caller (pipeline adapter) is
   * responsible for blocking the call when `result.atLimit` is true.
   */
  recordCall(sessionId: string): {
    readonly count: number;
    readonly atLimit: boolean;
    readonly firstHit: boolean;
  } {
    const prev = this.sessions.get(sessionId);
    const count = (prev?.count ?? 0) + 1;
    const atLimit = count > this.config.maxCalls;
    const firstHit = atLimit && !(prev?.limitFired ?? false);
    this.sessions.set(sessionId, {
      count,
      limitFired: prev?.limitFired === true || firstHit,
    });
    this.totalCalls++;
    if (firstHit) this.totalLimitsReached++;
    return { count, atLimit, firstHit };
  }

  /**
   * Build the event payload for callbacks (and any caller-side hook fan-out).
   */
  buildEvent(sessionId: string, count: number): ModelCallLimitEvent {
    return {
      sessionId,
      currentCount: count,
      maxCalls: this.config.maxCalls,
      hookEventName: "model_call_limit_reached",
    };
  }

  /**
   * Fire the registered callbacks for the limit event. Errors inside
   * each callback are caught + dropped — agent loops MUST NOT crash
   * because a notification handler threw.
   */
  async fireLimitReached(event: ModelCallLimitEvent): Promise<void> {
    const tasks: Array<Promise<void>> = [];
    if (this.config.onLimitReached) {
      tasks.push(
        Promise.resolve()
          .then(() => this.config.onLimitReached!(event))
          .catch(() => {
            // swallow — callback error must not abort the turn
          }) as Promise<void>,
      );
    }
    if (this.config.onUserNotify) {
      tasks.push(
        Promise.resolve()
          .then(() => this.config.onUserNotify!(event))
          .catch(() => {
            // swallow
          }) as Promise<void>,
      );
    }
    await Promise.all(tasks);
  }

  /**
   * Build the user-facing "limit reached" message that should be returned
   * to the agent loop in place of the next model response.
   */
  buildLimitMessage(count: number): string {
    return [
      `[ModelCallLimit] Model call limit reached (${count}/${this.config.maxCalls}).`,
      "The agent has stopped to prevent runaway looping. ",
      "Resume by raising the cap (model_call_limit) or starting a new session.",
    ].join("");
  }

  /** Reset state for a single session (typically on SessionEnd). */
  resetSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Clear ALL session state. */
  resetAll(): void {
    this.sessions.clear();
    this.totalCalls = 0;
    this.totalLimitsReached = 0;
  }

  getStats(): ModelCallLimitStats {
    return {
      totalSessions: this.sessions.size,
      totalCalls: this.totalCalls,
      totalLimitsReached: this.totalLimitsReached,
    };
  }

  /** Get current call count for a session (diagnostic). */
  getCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.count ?? 0;
  }

  getConfig(): ModelCallLimitConfig {
    return this.config;
  }
}

// ── Pipeline adapter ────────────────────────────────────────

/**
 * Pipeline order 24.8 — sits AFTER the loop / doom detectors so we count
 * a call only once any throttling layer has decided not to cancel it.
 *
 * Wiring:
 *   - `before` increments the counter for the session and, on first cross,
 *     dispatches the registered callbacks AND attaches a `cachedResponse`
 *     so the runtime can short-circuit the actual model call.
 *   - `after` is a no-op.
 */
export function createModelCallLimitMiddleware(instance: ModelCallLimitMiddleware): Middleware {
  return {
    name: "ModelCallLimit",
    order: 24.8,
    async before(ctx: MiddlewareContext): Promise<MiddlewareContext> {
      const { count, atLimit, firstHit } = instance.recordCall(ctx.sessionId);
      if (!atLimit) return ctx;

      if (firstHit) {
        const event = instance.buildEvent(ctx.sessionId, count);
        await instance.fireLimitReached(event);
      }

      const limitMessage = instance.buildLimitMessage(count);
      return {
        ...ctx,
        cachedResponse: ctx.cachedResponse
          ? `${ctx.cachedResponse}\n\n${limitMessage}`
          : limitMessage,
      };
    },
    after(_ctx: MiddlewareContext, result: AgentResult): AgentResult {
      return result;
    },
  };
}

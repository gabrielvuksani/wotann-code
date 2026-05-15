/**
 * tool-description-reset — periodic forced re-injection of tool schemas.
 *
 * Ported from GenericAgent's `agent_loop.py` (line 53):
 *
 *     if turn % 10 == 0: client.last_tools = ''
 *     # 每10轮重置一次工具描述，避免上下文过大导致的模型性能下降
 *
 * Long agent sessions suffer from "tool fatigue" — the model gradually
 * drifts away from the schema declared in the system prompt and starts
 * fabricating tool names or arguments. Re-injecting the tool descriptions
 * every N turns counteracts this without inflating context size, because
 * the caller's transport (e.g. an LLM client) caches the description and
 * skips re-sending while `lastSent === current`. Clearing the cache forces
 * one fresh send.
 *
 * This module is pure logic: it tracks the turn count and exposes a
 * `shouldResetTools()` predicate. The CALLER (the agent loop) is
 * responsible for invoking `counter.increment()` exactly once per turn
 * and acting on the predicate (e.g. clearing `client.lastTools` or
 * forcing a fresh `tools_schema` send).
 *
 * Quality bars honoured:
 *   - QB #7  per-call state: no module globals; every instance has its
 *     own counter. Two parallel agent loops are isolated.
 *   - QB #6  honest stubs: distinct methods for "advance" and
 *     "acknowledge" so the caller can't accidentally double-reset.
 *   - QB #14 commit-claim verification: every state transition is
 *     exercised by a real-code-path test.
 *
 * No I/O. No imports beyond the language. The runtime is the caller's
 * concern; this primitive only counts.
 */

/**
 * Default reset interval. Matches the GenericAgent constant (every 10
 * turns). Exposed as a named export so callers can detect the interval
 * without instantiating a counter (e.g. for tests or telemetry).
 *
 * The value 10 is a heuristic from the upstream project — turns 1-9
 * benefit from the cached schema, turn 10 forces a re-send. Smaller
 * intervals (e.g. 5) pay more bandwidth; larger intervals (e.g. 20)
 * risk model drift. 10 is a balance.
 */
export const RESET_INTERVAL = 10;

/**
 * Tracks the turn count of an agent loop and signals when the tool
 * description cache should be cleared.
 *
 * Usage shape (the caller composes this — `TurnCounter` itself is pure):
 *
 *   const counter = new TurnCounter();
 *   while (running) {
 *     counter.increment();
 *     if (counter.shouldResetTools()) {
 *       client.lastTools = "";       // force re-injection
 *       counter.acknowledgeReset();  // mark the reset as consumed
 *     }
 *     ... // run the turn
 *   }
 */
export class TurnCounter {
  /**
   * The interval at which `shouldResetTools()` returns `true`. Defaults
   * to `RESET_INTERVAL`. A counter constructed with a non-positive
   * interval will never signal a reset (a 0-interval counter is silent;
   * the caller can use this as a no-op switch).
   */
  private readonly interval: number;

  /**
   * Total turns observed so far. Starts at 0; `increment()` is what
   * pushes the counter forward. This is the value `count()` returns.
   */
  private turns: number;

  /**
   * Records whether the current turn's reset was already acknowledged.
   * Without this flag, calling `shouldResetTools()` twice in the same
   * turn would still return `true`, so a forgetful caller could
   * inadvertently force two re-injects. Once `acknowledgeReset()` runs,
   * `shouldResetTools()` returns `false` until the NEXT reset boundary.
   */
  private acknowledgedTurn: number;

  constructor(interval: number = RESET_INTERVAL) {
    // Coerce to a safe non-negative integer. A negative or fractional
    // interval is treated as 0 (silent counter) rather than throwing —
    // the agent loop should never crash because of a bad config.
    this.interval = Number.isFinite(interval) && interval > 0 ? Math.floor(interval) : 0;
    this.turns = 0;
    this.acknowledgedTurn = -1;
  }

  /**
   * Advance the turn counter by 1. Returns the new turn number, so the
   * caller can log it without a separate `count()` call.
   */
  increment(): number {
    this.turns += 1;
    return this.turns;
  }

  /**
   * Current turn number (0 before the first `increment()`).
   */
  count(): number {
    return this.turns;
  }

  /**
   * `true` exactly when the current turn is a reset boundary AND the
   * caller has not yet acknowledged it. Reset boundaries are every
   * `interval` turns: turn 10, 20, 30, … for the default.
   *
   * Turn 0 is NOT a reset boundary — the cache is empty by definition
   * before the first turn, so re-injecting before any work happens is
   * wasted bandwidth.
   */
  shouldResetTools(): boolean {
    if (this.interval <= 0) return false;
    if (this.turns === 0) return false;
    if (this.turns % this.interval !== 0) return false;
    // On a boundary turn, return true only once (until acknowledged).
    return this.acknowledgedTurn !== this.turns;
  }

  /**
   * Record that the caller has acted on the reset signal. After this,
   * `shouldResetTools()` returns `false` for the rest of this turn and
   * does not fire again until the next `interval`-multiple turn.
   *
   * Safe to call when no reset is pending — it just marks the current
   * turn as acknowledged. This is intentional: callers using a
   * defensive "acknowledge after every increment" pattern won't break.
   */
  acknowledgeReset(): void {
    this.acknowledgedTurn = this.turns;
  }
}

/**
 * Contract tests for src/loop/tool-description-reset.ts.
 *
 * Covers the full state machine of the TurnCounter:
 *   1. Initial state (turn 0, no reset)
 *   2. Increment moves the counter
 *   3. Reset fires exactly on `interval`-multiple turns
 *   4. `acknowledgeReset()` suppresses repeat firings within a turn
 *   5. Reset fires again on the next interval-multiple turn
 *   6. Custom interval is respected
 *   7. Non-positive interval is a silent counter
 *   8. Negative + non-finite intervals don't crash
 *   9. `RESET_INTERVAL` constant matches the upstream default (10)
 *  10. Independent counters don't share state
 */

import { describe, it, expect } from "vitest";
import {
  RESET_INTERVAL,
  TurnCounter,
} from "../../src/loop/tool-description-reset.js";

describe("tool-description-reset — TurnCounter primitive", () => {
  it("starts at turn 0 and reports no pending reset", () => {
    const c = new TurnCounter();
    expect(c.count()).toBe(0);
    expect(c.shouldResetTools()).toBe(false);
  });

  it("increment() advances the turn and returns the new value", () => {
    const c = new TurnCounter();
    expect(c.increment()).toBe(1);
    expect(c.increment()).toBe(2);
    expect(c.count()).toBe(2);
  });

  it("does NOT signal a reset before the first interval boundary", () => {
    const c = new TurnCounter();
    for (let i = 1; i < RESET_INTERVAL; i++) {
      c.increment();
      expect(c.shouldResetTools()).toBe(false);
    }
  });

  it("signals a reset exactly on the interval boundary (turn 10)", () => {
    const c = new TurnCounter();
    for (let i = 1; i <= RESET_INTERVAL; i++) c.increment();
    expect(c.count()).toBe(RESET_INTERVAL);
    expect(c.shouldResetTools()).toBe(true);
  });

  it("acknowledgeReset() suppresses repeat firings on the same turn", () => {
    const c = new TurnCounter();
    for (let i = 1; i <= RESET_INTERVAL; i++) c.increment();
    expect(c.shouldResetTools()).toBe(true);
    c.acknowledgeReset();
    expect(c.shouldResetTools()).toBe(false);
    // Calling acknowledgeReset twice is a no-op.
    c.acknowledgeReset();
    expect(c.shouldResetTools()).toBe(false);
  });

  it("fires again on the NEXT interval-multiple turn (turn 20)", () => {
    const c = new TurnCounter();
    for (let i = 1; i <= RESET_INTERVAL; i++) c.increment();
    c.acknowledgeReset();
    for (let i = 1; i < RESET_INTERVAL; i++) {
      c.increment();
      expect(c.shouldResetTools()).toBe(false);
    }
    c.increment();
    expect(c.count()).toBe(RESET_INTERVAL * 2);
    expect(c.shouldResetTools()).toBe(true);
  });

  it("respects a custom positive interval (every 3 turns)", () => {
    const c = new TurnCounter(3);
    c.increment(); // 1
    expect(c.shouldResetTools()).toBe(false);
    c.increment(); // 2
    expect(c.shouldResetTools()).toBe(false);
    c.increment(); // 3
    expect(c.shouldResetTools()).toBe(true);
    c.acknowledgeReset();
    c.increment(); // 4
    expect(c.shouldResetTools()).toBe(false);
    c.increment(); // 5
    c.increment(); // 6
    expect(c.shouldResetTools()).toBe(true);
  });

  it("treats interval=0 as a silent counter (never fires)", () => {
    const c = new TurnCounter(0);
    for (let i = 0; i < 50; i++) {
      c.increment();
      expect(c.shouldResetTools()).toBe(false);
    }
  });

  it("treats negative / non-finite intervals as silent (no crash)", () => {
    const negative = new TurnCounter(-5);
    for (let i = 0; i < 20; i++) negative.increment();
    expect(negative.shouldResetTools()).toBe(false);

    const nan = new TurnCounter(Number.NaN);
    for (let i = 0; i < 20; i++) nan.increment();
    expect(nan.shouldResetTools()).toBe(false);

    const inf = new TurnCounter(Number.POSITIVE_INFINITY);
    for (let i = 0; i < 20; i++) inf.increment();
    expect(inf.shouldResetTools()).toBe(false);
  });

  it("two TurnCounter instances do NOT share state (per-call state)", () => {
    const a = new TurnCounter();
    const b = new TurnCounter(2);

    for (let i = 1; i <= 10; i++) a.increment();
    expect(a.shouldResetTools()).toBe(true);
    expect(b.count()).toBe(0);
    expect(b.shouldResetTools()).toBe(false);

    b.increment();
    b.increment();
    expect(b.shouldResetTools()).toBe(true);
    // `a` is still at its own state, not affected by `b`.
    expect(a.count()).toBe(10);
  });

  it("RESET_INTERVAL constant matches the upstream GenericAgent default", () => {
    expect(RESET_INTERVAL).toBe(10);
  });
});

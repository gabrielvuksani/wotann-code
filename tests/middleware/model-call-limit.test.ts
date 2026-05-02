/**
 * Tests for ModelCallLimitMiddleware (open-swe port).
 *
 * Coverage:
 *   - Counter increments per session.
 *   - Cap enforcement and message generation.
 *   - Hook event payload + onLimitReached callback fires once.
 *   - Per-session isolation (Quality Bar #7).
 *   - Reset on session end.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  ModelCallLimitMiddleware,
  createModelCallLimitMiddleware,
  type ModelCallLimitEvent,
} from "../../src/middleware/model-call-limit.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";

function makeCtx(sessionId = "s1"): MiddlewareContext {
  return {
    sessionId,
    userMessage: "test",
    recentHistory: [],
    workingDir: "/tmp",
  };
}

describe("ModelCallLimitMiddleware — counter and cap", () => {
  let mw: ModelCallLimitMiddleware;

  beforeEach(() => {
    mw = new ModelCallLimitMiddleware({ maxCalls: 3 });
  });

  it("increments per call and returns atLimit=false until the cap", () => {
    expect(mw.recordCall("s1").atLimit).toBe(false);
    expect(mw.recordCall("s1").atLimit).toBe(false);
    expect(mw.recordCall("s1").atLimit).toBe(false);
    // 4th call exceeds the cap of 3
    const fourth = mw.recordCall("s1");
    expect(fourth.atLimit).toBe(true);
    expect(fourth.firstHit).toBe(true);
    expect(fourth.count).toBe(4);
  });

  it("only fires `firstHit` once per session", () => {
    for (let i = 0; i < 3; i++) mw.recordCall("s1");
    expect(mw.recordCall("s1").firstHit).toBe(true);
    expect(mw.recordCall("s1").firstHit).toBe(false);
    expect(mw.recordCall("s1").firstHit).toBe(false);
  });

  it("isolates counts across sessions (no module-global cross-talk)", () => {
    for (let i = 0; i < 3; i++) mw.recordCall("alice");
    expect(mw.getCount("alice")).toBe(3);
    expect(mw.getCount("bob")).toBe(0);
    // Bob can still record cleanly even though Alice is at cap
    expect(mw.recordCall("bob").atLimit).toBe(false);
  });

  it("rejects invalid maxCalls config", () => {
    expect(() => new ModelCallLimitMiddleware({ maxCalls: 0 })).toThrow();
    expect(() => new ModelCallLimitMiddleware({ maxCalls: -1 })).toThrow();
  });
});

describe("ModelCallLimitMiddleware — hook callbacks", () => {
  it("fires onLimitReached and onUserNotify exactly once when limit crossed", async () => {
    const fires: ModelCallLimitEvent[] = [];
    const notifies: ModelCallLimitEvent[] = [];
    const mw = new ModelCallLimitMiddleware({
      maxCalls: 1,
      onLimitReached: (e) => {
        fires.push(e);
      },
      onUserNotify: (e) => {
        notifies.push(e);
      },
    });

    // first call inside cap
    expect(mw.recordCall("s1").atLimit).toBe(false);
    // second call exceeds → first hit
    const second = mw.recordCall("s1");
    expect(second.firstHit).toBe(true);
    await mw.fireLimitReached(mw.buildEvent("s1", second.count));

    expect(fires).toHaveLength(1);
    expect(fires[0]!.hookEventName).toBe("model_call_limit_reached");
    expect(fires[0]!.maxCalls).toBe(1);
    expect(fires[0]!.currentCount).toBe(2);
    expect(notifies).toHaveLength(1);
  });

  it("swallows callback errors so the agent loop is never crashed", async () => {
    const mw = new ModelCallLimitMiddleware({
      maxCalls: 1,
      onLimitReached: () => {
        throw new Error("notification handler exploded");
      },
    });
    mw.recordCall("s1");
    const second = mw.recordCall("s1");
    // Should resolve, not throw.
    await expect(mw.fireLimitReached(mw.buildEvent("s1", second.count))).resolves.toBeUndefined();
  });
});

describe("ModelCallLimitMiddleware — reset", () => {
  it("resetSession clears state for one session only", () => {
    const mw = new ModelCallLimitMiddleware({ maxCalls: 5 });
    mw.recordCall("a");
    mw.recordCall("a");
    mw.recordCall("b");
    mw.resetSession("a");
    expect(mw.getCount("a")).toBe(0);
    expect(mw.getCount("b")).toBe(1);
  });

  it("resetAll clears every session and the totals", () => {
    const mw = new ModelCallLimitMiddleware({ maxCalls: 2 });
    mw.recordCall("a");
    mw.recordCall("a");
    mw.recordCall("a"); // crosses
    mw.resetAll();
    expect(mw.getCount("a")).toBe(0);
    expect(mw.getStats().totalCalls).toBe(0);
    expect(mw.getStats().totalLimitsReached).toBe(0);
  });
});

describe("createModelCallLimitMiddleware — pipeline adapter", () => {
  it("attaches a cachedResponse describing the limit", async () => {
    const mw = new ModelCallLimitMiddleware({ maxCalls: 1 });
    const layer = createModelCallLimitMiddleware(mw);
    // first call — under cap
    const first = await layer.before!(makeCtx("s1"));
    expect(first.cachedResponse).toBeUndefined();
    // second call — over cap
    const second = await layer.before!(makeCtx("s1"));
    expect(second.cachedResponse).toContain("Model call limit reached");
    expect(second.cachedResponse).toContain("(2/1)");
  });

  it("preserves an existing cachedResponse by appending", async () => {
    const mw = new ModelCallLimitMiddleware({ maxCalls: 1 });
    const layer = createModelCallLimitMiddleware(mw);
    await layer.before!(makeCtx("s1")); // first call OK
    const ctxWithPrev = { ...makeCtx("s1"), cachedResponse: "earlier message" };
    const out = await layer.before!(ctxWithPrev);
    expect(out.cachedResponse).toContain("earlier message");
    expect(out.cachedResponse).toContain("Model call limit reached");
  });

  it("after-phase passes results through", () => {
    const mw = new ModelCallLimitMiddleware({ maxCalls: 1 });
    const layer = createModelCallLimitMiddleware(mw);
    const result = { content: "ok", success: true };
    expect(layer.after!(makeCtx(), result)).toBe(result);
  });
});

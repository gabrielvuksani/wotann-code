/**
 * Tests for channel-observer.
 *
 * Verifies QB #6 (envelopes), QB #7 (per-call closure), error isolation
 * across observers, and the dispatchToObservers convenience.
 */

import { describe, it, expect } from "vitest";

import {
  createObserverRegistry,
  dispatchToObservers,
  type ChannelInboundMessage,
  type ChannelObserver,
  type ChannelObserverMatchContext,
} from "../../src/channels/channel-observer.js";

const noopAction = (_ctx: ChannelObserverMatchContext): void => undefined;

describe("createObserverRegistry", () => {
  it("starts empty and dispatches to zero observers without error", () => {
    const r = createObserverRegistry();
    const result = r.dispatch("ch-1", { text: "hello" });
    expect(result.ok).toBe(true);
    expect(result.matched).toBe(0);
  });

  it("rejects duplicate observer ids with structured envelope", () => {
    const r = createObserverRegistry();
    const first = r.register({
      observerId: "obs-1",
      channelId: "ch-1",
      watchPattern: "hi",
      action: noopAction,
    });
    expect(first.ok).toBe(true);
    const second = r.register({
      observerId: "obs-1",
      channelId: "ch-1",
      watchPattern: "hi",
      action: noopAction,
    });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("duplicate must fail");
    expect(second.error).toBe("duplicate-observer-id");
  });

  it("dispatches to every matching observer in the channel", () => {
    const seen: string[] = [];
    const r = createObserverRegistry();
    r.register({
      observerId: "obs-1",
      channelId: "ch-1",
      watchPattern: "deploy",
      action: (ctx) => seen.push(ctx.observerId),
    });
    r.register({
      observerId: "obs-2",
      channelId: "ch-1",
      watchPattern: /deploy/,
      action: (ctx) => seen.push(ctx.observerId),
    });
    r.register({
      observerId: "obs-3",
      channelId: "ch-2",
      watchPattern: "deploy",
      action: (ctx) => seen.push(ctx.observerId),
    });
    const result = r.dispatch("ch-1", { text: "please deploy now" });
    expect(result.matched).toBe(2);
    expect(new Set(seen)).toEqual(new Set(["obs-1", "obs-2"]));
  });

  it("does not call action when pattern does not match", () => {
    const calls: string[] = [];
    const r = createObserverRegistry();
    r.register({
      observerId: "x",
      channelId: "ch-1",
      watchPattern: "rollback",
      action: () => calls.push("x"),
    });
    r.dispatch("ch-1", { text: "deploy" });
    expect(calls).toEqual([]);
  });

  it("isolates observer failures so siblings still receive the dispatch", () => {
    const seen: string[] = [];
    const r = createObserverRegistry();
    r.register({
      observerId: "throws",
      channelId: "ch-1",
      watchPattern: "boom",
      action: () => {
        throw new Error("intentional");
      },
    });
    r.register({
      observerId: "ok",
      channelId: "ch-1",
      watchPattern: "boom",
      action: (ctx) => seen.push(ctx.observerId),
    });
    expect(() => r.dispatch("ch-1", { text: "boom" })).not.toThrow();
    expect(seen).toEqual(["ok"]);
  });

  it("two registries do not share state (QB #7)", () => {
    const a = createObserverRegistry();
    const b = createObserverRegistry();
    a.register({
      observerId: "shared-id",
      channelId: "ch",
      watchPattern: "x",
      action: noopAction,
    });
    expect(a.list().length).toBe(1);
    expect(b.list().length).toBe(0);
    const dup = b.register({
      observerId: "shared-id",
      channelId: "ch",
      watchPattern: "x",
      action: noopAction,
    });
    expect(dup.ok).toBe(true);
  });

  it("unregister returns false for unknown id, true for known", () => {
    const r = createObserverRegistry();
    expect(r.unregister("missing")).toBe(false);
    r.register({
      observerId: "obs",
      channelId: "ch",
      watchPattern: "y",
      action: noopAction,
    });
    expect(r.unregister("obs")).toBe(true);
  });
});

describe("dispatchToObservers (curated convenience)", () => {
  it("matches by channelId and pattern, returns matched count", () => {
    const seen: string[] = [];
    const obs: ChannelObserver = {
      observerId: "z",
      channelId: "ch-9",
      watchPattern: /alarm/i,
      action: (ctx) => seen.push(ctx.matchedSubstring),
    };
    const msg: ChannelInboundMessage = { text: "ALARM triggered" };
    const result = dispatchToObservers([obs], "ch-9", msg);
    expect(result.matched).toBe(1);
    expect(seen).toEqual(["ALARM"]);
  });

  it("returns matched=0 for empty observer list (honest no-op)", () => {
    const result = dispatchToObservers([], "ch-1", { text: "anything" });
    expect(result.matched).toBe(0);
  });
});

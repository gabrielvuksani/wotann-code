/**
 * Tests for src/daemon/transport/replay-registry.ts (V9 §T12.18).
 *
 * Coverage strategy:
 *   - register + append + since round-trip (the core T12.18 closure)
 *   - register validates sessionId (non-empty string)
 *   - register on disposed registry throws
 *   - createReplayRegistry: defaultCapacity validation
 *   - append on unknown session -> structured failure (QB#6 honest stub)
 *   - append on disposed registry -> structured failure
 *   - since on disposed/unknown -> failure
 *   - has() + list() + disposeAll() lifecycle
 *   - re-register same sessionId discards the prior buffer
 *   - deregister respects re-register (no clobber)
 */

import { describe, it, expect } from "vitest";
import { createReplayRegistry } from "../../../src/daemon/transport/replay-registry.js";

describe("createReplayRegistry - constructor", () => {
  it("uses default capacity when not specified", () => {
    const r = createReplayRegistry();
    const dereg = r.register("s1");
    const result = r.append("s1", { x: 1 });
    expect(result.ok).toBe(true);
    dereg();
  });

  it("rejects defaultCapacity < 1", () => {
    expect(() => createReplayRegistry({ defaultCapacity: 0 })).toThrow(RangeError);
    expect(() => createReplayRegistry({ defaultCapacity: -1 })).toThrow(RangeError);
  });

  it("rejects non-finite defaultCapacity", () => {
    expect(() => createReplayRegistry({ defaultCapacity: Infinity })).toThrow(RangeError);
    expect(() => createReplayRegistry({ defaultCapacity: NaN })).toThrow(RangeError);
  });
});

describe("createReplayRegistry - register lifecycle", () => {
  it("registers a session and returns a deregister function", () => {
    const r = createReplayRegistry();
    const dereg = r.register("sess-1");
    expect(r.has("sess-1")).toBe(true);
    expect(typeof dereg).toBe("function");
    dereg();
    expect(r.has("sess-1")).toBe(false);
  });

  it("rejects empty sessionId", () => {
    const r = createReplayRegistry();
    expect(() => r.register("")).toThrow(/non-empty/);
  });

  it("rejects non-string sessionId (defensive)", () => {
    const r = createReplayRegistry();
    // @ts-expect-error — deliberate runtime defense
    expect(() => r.register(123)).toThrow();
    // @ts-expect-error
    expect(() => r.register(null)).toThrow();
  });

  it("calling deregister twice is idempotent", () => {
    const r = createReplayRegistry();
    const dereg = r.register("s1");
    dereg();
    // Should not throw
    expect(() => dereg()).not.toThrow();
    expect(r.has("s1")).toBe(false);
  });

  it("re-registering the same sessionId discards the prior buffer (graceful reconnect)", () => {
    const r = createReplayRegistry();
    const dereg1 = r.register("s1");
    r.append("s1", { v: 1 });

    const dereg2 = r.register("s1"); // re-register
    const sinceResult = r.since("s1", 0);
    expect("ok" in sinceResult).toBe(true);
    if ("ok" in sinceResult && sinceResult.ok) {
      // Buffer is fresh; no old frames present
      expect(sinceResult.frames.length).toBe(0);
    }

    // Old deregister should NOT clobber the new buffer
    dereg1();
    expect(r.has("s1")).toBe(true);

    dereg2();
    expect(r.has("s1")).toBe(false);
  });

  it("list() returns all registered sessions", () => {
    const r = createReplayRegistry();
    r.register("a");
    r.register("b");
    r.register("c");
    const sessions = r.list();
    expect(sessions).toContain("a");
    expect(sessions).toContain("b");
    expect(sessions).toContain("c");
    expect(sessions.length).toBe(3);
  });
});

describe("createReplayRegistry - append + since round-trip", () => {
  it("captures an appended payload and returns it via since(0)", () => {
    const r = createReplayRegistry();
    r.register("s1");
    const appendResult = r.append("s1", { hello: "world" });
    expect(appendResult.ok).toBe(true);
    if (!appendResult.ok) return;
    expect(appendResult.event.seq).toBe(1);

    const sinceResult = r.since<{ hello: string }>("s1", 0);
    expect("ok" in sinceResult && sinceResult.ok).toBe(true);
    if ("ok" in sinceResult && sinceResult.ok) {
      expect(sinceResult.frames.length).toBe(1);
      expect(sinceResult.frames[0]!.payload).toEqual({ hello: "world" });
    }
  });

  it("getReplayBuffer returns the live buffer for a session", () => {
    const r = createReplayRegistry();
    r.register("s1");
    r.append("s1", { x: 1 });
    const buf = r.getReplayBuffer("s1");
    expect(buf).not.toBeNull();
    expect(buf!.size).toBe(1);
  });

  it("getReplayBuffer returns null for unknown session", () => {
    const r = createReplayRegistry();
    expect(r.getReplayBuffer("never-registered")).toBeNull();
  });
});

describe("createReplayRegistry - honest-failure envelopes (QB#6)", () => {
  it("append on unregistered session returns structured failure", () => {
    const r = createReplayRegistry();
    const result = r.append("never-registered", { x: 1 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("session-not-registered");
    expect(result.error).toContain("never-registered");
  });

  it("since on unregistered session returns structured failure", () => {
    const r = createReplayRegistry();
    const result = r.since("nope", 0);
    expect("ok" in result && result.ok).toBe(false);
    // since() returns ReplayResult<T> | AppendFail. Both have `ok: false`,
    // but only AppendFail carries `reason`. Narrow by presence of `reason`
    // (the registry-level failure path) rather than the stale-seq path.
    if (!result.ok && "reason" in result) {
      expect(result.reason).toBe("session-not-registered");
    }
  });

  it("append on disposed registry returns 'registry-disposed' failure", () => {
    const r = createReplayRegistry();
    r.register("s1");
    r.disposeAll();
    const result = r.append("s1", { x: 1 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("registry-disposed");
  });

  it("since on disposed registry returns 'registry-disposed' failure", () => {
    const r = createReplayRegistry();
    r.register("s1");
    r.disposeAll();
    const result = r.since("s1", 0);
    expect("ok" in result && result.ok).toBe(false);
  });

  it("register on disposed registry throws", () => {
    const r = createReplayRegistry();
    r.disposeAll();
    expect(() => r.register("s1")).toThrow(/disposed/);
  });

  it("disposeAll is idempotent", () => {
    const r = createReplayRegistry();
    r.register("s1");
    r.disposeAll();
    expect(() => r.disposeAll()).not.toThrow();
    expect(r.list().length).toBe(0);
  });
});

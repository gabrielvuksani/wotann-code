/**
 * Tests for src/orchestration/signals.ts — typed pub/sub between agents.
 *
 * Each test owns its own bus via `createSignalBus()` — no module
 * globals, no leakage across tests. Synchronous emit semantics are
 * verified explicitly because the autonomous executor relies on
 * subscribers seeing emits BEFORE the emit() call returns.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SignalBus,
  type Signal,
  createSignalBus,
} from "../../src/orchestration/signals.js";

describe("SignalBus — emit + subscribe", () => {
  let bus: SignalBus;

  beforeEach(() => {
    bus = createSignalBus();
  });

  afterEach(() => {
    bus.close();
  });

  it("delivers an emit to a matching subscriber synchronously", () => {
    const received: Signal<unknown>[] = [];
    bus.subscribe("broadcast", (sig) => received.push(sig));
    const envelope = bus.emit("broadcast", "agent-1", { hello: "world" });
    expect(received).toHaveLength(1);
    expect(received[0]?.payload).toEqual({ hello: "world" });
    expect(received[0]?.from).toBe("agent-1");
    expect(received[0]).toEqual(envelope);
  });

  it("does NOT deliver to subscribers of other kinds", () => {
    const broadcast: Signal<unknown>[] = [];
    const request: Signal<unknown>[] = [];
    bus.subscribe("broadcast", (s) => broadcast.push(s));
    bus.subscribe("request", (s) => request.push(s));
    bus.emit("broadcast", "a1", "msg");
    expect(broadcast).toHaveLength(1);
    expect(request).toHaveLength(0);
  });

  it("invokes multiple subscribers in registration order", () => {
    const order: number[] = [];
    bus.subscribe("broadcast", () => order.push(1));
    bus.subscribe("broadcast", () => order.push(2));
    bus.subscribe("broadcast", () => order.push(3));
    bus.emit("broadcast", "a1", null);
    expect(order).toEqual([1, 2, 3]);
  });

  it("emitter envelope is frozen — caller cannot mutate", () => {
    const envelope = bus.emit("broadcast", "a", "x");
    expect(Object.isFrozen(envelope)).toBe(true);
    expect(() => {
      (envelope as unknown as { from: string }).from = "tampered";
    }).toThrow();
  });

  it("rejects emits without a 'from' agent id", () => {
    expect(() => bus.emit("broadcast", "", "x")).toThrow(/Invalid 'from'/);
    expect(() => bus.emit("broadcast", undefined as unknown as string, "x")).toThrow(
      /Invalid 'from'/,
    );
  });

  it("includes optional 'to' when provided, omits otherwise", () => {
    const with_to = bus.emit("request", "a1", "ping", { to: "a2" });
    const without_to = bus.emit("request", "a1", "ping");
    expect(with_to.to).toBe("a2");
    expect(without_to.to).toBeUndefined();
  });
});

describe("SignalBus — dispose & once", () => {
  let bus: SignalBus;

  beforeEach(() => {
    bus = createSignalBus();
  });

  afterEach(() => {
    bus.close();
  });

  it("dispose unsubscribes a handler", () => {
    const fn = vi.fn();
    const dispose = bus.subscribe("broadcast", fn);
    bus.emit("broadcast", "a", "x");
    expect(fn).toHaveBeenCalledTimes(1);
    dispose();
    bus.emit("broadcast", "a", "y");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("dispose is idempotent", () => {
    const fn = vi.fn();
    const dispose = bus.subscribe("broadcast", fn);
    dispose();
    dispose(); // no-op, no throw
    bus.emit("broadcast", "a", "x");
    expect(fn).not.toHaveBeenCalled();
  });

  it("once fires exactly one time then auto-unsubscribes", () => {
    const fn = vi.fn();
    bus.once("reply", fn);
    bus.emit("reply", "a", "first");
    bus.emit("reply", "a", "second");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("once dispose cancels pre-emit", () => {
    const fn = vi.fn();
    const dispose = bus.once("reply", fn);
    dispose();
    bus.emit("reply", "a", "x");
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("SignalBus — stats + capacity + close", () => {
  it("stats reports per-kind emit counts and subscriber counts", () => {
    const bus = createSignalBus();
    bus.subscribe("broadcast", () => {});
    bus.subscribe("broadcast", () => {});
    bus.subscribe("request", () => {});
    bus.emit("broadcast", "a", 1);
    bus.emit("broadcast", "a", 2);
    bus.emit("request", "a", 3);
    const stats = bus.stats();
    expect(stats.subscribers.broadcast).toBe(2);
    expect(stats.subscribers.request).toBe(1);
    expect(stats.emitted.broadcast).toBe(2);
    expect(stats.emitted.request).toBe(1);
    expect(stats.totalEmitted).toBe(3);
    expect(Object.isFrozen(stats)).toBe(true);
    expect(Object.isFrozen(stats.emitted)).toBe(true);
    bus.close();
  });

  it("maxSubscribersPerKind refuses overflow", () => {
    const bus = createSignalBus({ maxSubscribersPerKind: 2 });
    bus.subscribe("broadcast", () => {});
    bus.subscribe("broadcast", () => {});
    expect(() => bus.subscribe("broadcast", () => {})).toThrow(/Too many subscribers/);
    bus.close();
  });

  it("close() is idempotent; further ops throw", () => {
    const bus = createSignalBus();
    bus.subscribe("broadcast", () => {});
    bus.close();
    bus.close(); // no-op
    expect(() => bus.emit("broadcast", "a", "x")).toThrow(/closed/);
    expect(() => bus.subscribe("broadcast", () => {})).toThrow(/closed/);
    expect(() => bus.stats()).toThrow(/closed/);
  });

  it("subscriberCount reports current count for a kind", () => {
    const bus = createSignalBus();
    expect(bus.subscriberCount("broadcast")).toBe(0);
    const d1 = bus.subscribe("broadcast", () => {});
    const d2 = bus.subscribe("broadcast", () => {});
    expect(bus.subscriberCount("broadcast")).toBe(2);
    d1();
    expect(bus.subscriberCount("broadcast")).toBe(1);
    d2();
    expect(bus.subscriberCount("broadcast")).toBe(0);
    bus.close();
  });
});

describe("SignalBus — clock injection + task lifecycle", () => {
  it("respects injected clock for ts default", () => {
    let t = 5_000;
    const bus = createSignalBus({ now: () => t });
    const e1 = bus.emit("broadcast", "a", "x");
    expect(e1.ts).toBe(5_000);
    t = 6_000;
    const e2 = bus.emit("broadcast", "a", "y");
    expect(e2.ts).toBe(6_000);
    bus.close();
  });

  it("models a task-claim / task-release exchange", () => {
    const bus = createSignalBus();
    const claims: string[] = [];
    const releases: string[] = [];
    bus.subscribe<{ taskId: string }>("task-claim", (s) => claims.push(s.payload.taskId));
    bus.subscribe<{ taskId: string }>("task-release", (s) => releases.push(s.payload.taskId));
    bus.emit("task-claim", "worker-1", { taskId: "t-42" });
    bus.emit("task-release", "worker-1", { taskId: "t-42" });
    expect(claims).toEqual(["t-42"]);
    expect(releases).toEqual(["t-42"]);
    bus.close();
  });

  it("models a request/reply round-trip with once()", () => {
    const bus = createSignalBus();
    let reply: string | null = null;
    bus.once<string>("reply", (s) => {
      reply = s.payload;
    });
    bus.subscribe<string>("request", (s) => {
      bus.emit("reply", "responder", `pong:${s.payload}`, { to: s.from });
    });
    bus.emit("request", "asker", "hello");
    expect(reply).toBe("pong:hello");
    bus.close();
  });
});

/**
 * Reflection Stream tests — event append, immutability, reflect window.
 */

import { describe, it, expect } from "vitest";
import {
  emptyStream,
  addEvent,
  reflect,
  filterEvents,
  type ReflectionEvent,
  type ReflectFn,
} from "../../src/orchestration/reflection-stream.js";

const E1: ReflectionEvent = { ts: 1, type: "perception", content: "saw cat", importance: 3 };
const E2: ReflectionEvent = { ts: 2, type: "action", content: "petted cat", importance: 5 };
const E3: ReflectionEvent = { ts: 3, type: "thought", content: "cats are nice", importance: 7 };

describe("reflection-stream.addEvent", () => {
  it("returns a NEW stream each time (immutability)", () => {
    const s0 = emptyStream();
    const s1 = addEvent(s0, E1);
    const s2 = addEvent(s1, E2);
    expect(s0.events).toHaveLength(0);
    expect(s1.events).toHaveLength(1);
    expect(s2.events).toHaveLength(2);
    // Original streams not mutated.
    expect(s0.events).not.toBe(s1.events);
    expect(s1.events).not.toBe(s2.events);
  });

  it("freezes the events array", () => {
    const s = addEvent(emptyStream(), E1);
    expect(Object.isFrozen(s.events)).toBe(true);
  });

  it("rejects malformed events", () => {
    // @ts-expect-error — bad type
    expect(() => addEvent(emptyStream(), { ts: 1, type: "bogus", content: "x", importance: 1 })).toThrow(
      /invalid event.type/,
    );
    expect(() => addEvent(emptyStream(), { ...E1, importance: 99 })).toThrow(
      /importance must be a number in/,
    );
    expect(() => addEvent(emptyStream(), { ...E1, content: "" })).toThrow(
      /content must be a non-empty string/,
    );
    expect(() => addEvent(emptyStream(), { ...E1, ts: NaN })).toThrow(/ts must be a finite/);
  });
});

describe("reflection-stream.reflect", () => {
  it("returns deterministic fixture summary when reflectFn missing", async () => {
    const s = addEvent(addEvent(addEvent(emptyStream(), E1), E2), E3);
    const out = await reflect(s, undefined, { now: () => 100 });
    expect(out.observation.type).toBe("observation");
    expect(out.observation.content).toContain("3 events");
    expect(out.observation.ts).toBe(100);
    // Original stream should be unaltered (new stream returned).
    expect(s.events).toHaveLength(3);
    expect(out.stream.events).toHaveLength(4);
  });

  it("invokes the supplied reflectFn with windowed events", async () => {
    let seen: readonly ReflectionEvent[] = [];
    const fn: ReflectFn = async (input) => {
      seen = input.recentEvents;
      return { summary: "summary text", importance: 6 };
    };
    const s = addEvent(addEvent(addEvent(emptyStream(), E1), E2), E3);
    const out = await reflect(s, fn, { windowSize: 2, now: () => 42 });
    // Most recent 2 events.
    expect(seen.map((e) => e.content)).toEqual(["petted cat", "cats are nice"]);
    expect(out.observation.content).toBe("summary text");
    expect(out.observation.importance).toBe(6);
  });

  it("filters by importance threshold", async () => {
    let seen: readonly ReflectionEvent[] = [];
    const fn: ReflectFn = async (input) => {
      seen = input.recentEvents;
      return { summary: "x", importance: 1 };
    };
    const s = addEvent(addEvent(addEvent(emptyStream(), E1), E2), E3);
    await reflect(s, fn, { importanceThreshold: 5 });
    expect(seen.map((e) => e.content)).toEqual(["petted cat", "cats are nice"]);
  });

  it("falls back gracefully when reflectFn throws", async () => {
    const fn: ReflectFn = async () => {
      throw new Error("model offline");
    };
    const s = addEvent(emptyStream(), E1);
    const out = await reflect(s, fn);
    expect(out.observation.content).toContain("[reflection-fixture-error]");
    expect(out.observation.content).toContain("model offline");
  });

  it("rejects windowSize < 1", async () => {
    await expect(reflect(emptyStream(), undefined, { windowSize: 0 })).rejects.toThrow(/windowSize/);
  });
});

describe("reflection-stream.filterEvents", () => {
  it("returns matching events in stream order", () => {
    const s = addEvent(addEvent(addEvent(emptyStream(), E1), E2), E3);
    const r = filterEvents(s, (e) => e.importance >= 5);
    expect(r.map((e) => e.content)).toEqual(["petted cat", "cats are nice"]);
    expect(Object.isFrozen(r)).toBe(true);
  });
});

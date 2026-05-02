/**
 * Unit tests for handoff-history accumulator (goose c365e7b port).
 *
 * Coverage:
 *   - Empty start: no events.
 *   - record() appends and returns a new history.
 *   - record() does not mutate the original.
 *   - replay() returns events in chronological order.
 *   - filterHandoffs by fromAgent / toAgent.
 *   - lastFrom returns the most recent event by agent.
 *   - record() rejects malformed events.
 *   - Frozen events resist post-hoc mutation.
 *   - Nested payload deep-freeze.
 */

import { describe, expect, it } from "vitest";
import {
  record,
  replay,
  filterHandoffs,
  lastFrom,
  EMPTY_HANDOFF_HISTORY,
  InvalidHandoffEventError,
  type HandoffEvent,
} from "../../src/orchestration/handoff-history.js";

const ev = (overrides: Partial<HandoffEvent> = {}): HandoffEvent => ({
  fromAgent: overrides.fromAgent ?? "alice",
  toAgent: overrides.toAgent ?? "bob",
  ts: overrides.ts ?? 1_000_000,
  payload: overrides.payload ?? { msg: "hello" },
});

describe("handoff-history — record / replay", () => {
  it("EMPTY_HANDOFF_HISTORY has no events", () => {
    expect(replay(EMPTY_HANDOFF_HISTORY)).toEqual([]);
  });

  it("record appends and returns a new history", () => {
    const h1 = record(EMPTY_HANDOFF_HISTORY, ev({ ts: 1 }));
    expect(h1.events).toHaveLength(1);
    expect(h1).not.toBe(EMPTY_HANDOFF_HISTORY);
  });

  it("record does not mutate the original", () => {
    const h1 = record(EMPTY_HANDOFF_HISTORY, ev({ ts: 1 }));
    record(h1, ev({ ts: 2 }));
    expect(h1.events).toHaveLength(1);
  });

  it("replay returns events in insertion order", () => {
    let h = EMPTY_HANDOFF_HISTORY;
    h = record(h, ev({ ts: 100, fromAgent: "alice" }));
    h = record(h, ev({ ts: 200, fromAgent: "bob" }));
    h = record(h, ev({ ts: 300, fromAgent: "carol" }));
    expect(replay(h).map((e) => e.fromAgent)).toEqual(["alice", "bob", "carol"]);
  });
});

describe("handoff-history — filtering", () => {
  it("filters by fromAgent", () => {
    let h = EMPTY_HANDOFF_HISTORY;
    h = record(h, ev({ fromAgent: "alice", toAgent: "bob" }));
    h = record(h, ev({ fromAgent: "carol", toAgent: "bob" }));
    h = record(h, ev({ fromAgent: "alice", toAgent: "dave" }));
    const out = filterHandoffs(h, { fromAgent: "alice" });
    expect(out).toHaveLength(2);
  });

  it("filters by toAgent", () => {
    let h = EMPTY_HANDOFF_HISTORY;
    h = record(h, ev({ fromAgent: "a", toAgent: "x" }));
    h = record(h, ev({ fromAgent: "b", toAgent: "y" }));
    expect(filterHandoffs(h, { toAgent: "y" })).toHaveLength(1);
  });

  it("filters by both fromAgent and toAgent", () => {
    let h = EMPTY_HANDOFF_HISTORY;
    h = record(h, ev({ fromAgent: "a", toAgent: "x" }));
    h = record(h, ev({ fromAgent: "a", toAgent: "y" }));
    expect(filterHandoffs(h, { fromAgent: "a", toAgent: "y" })).toHaveLength(1);
  });

  it("lastFrom returns the most recent event from an agent", () => {
    let h = EMPTY_HANDOFF_HISTORY;
    h = record(h, ev({ fromAgent: "alice", ts: 1 }));
    h = record(h, ev({ fromAgent: "bob", ts: 2 }));
    h = record(h, ev({ fromAgent: "alice", ts: 3 }));
    const r = lastFrom(h, "alice");
    expect(r?.ts).toBe(3);
  });

  it("lastFrom returns undefined when no match", () => {
    expect(lastFrom(EMPTY_HANDOFF_HISTORY, "ghost")).toBeUndefined();
  });
});

describe("handoff-history — validation", () => {
  it("rejects empty fromAgent", () => {
    expect(() => record(EMPTY_HANDOFF_HISTORY, ev({ fromAgent: "" }))).toThrowError(
      InvalidHandoffEventError,
    );
  });

  it("rejects empty toAgent", () => {
    expect(() => record(EMPTY_HANDOFF_HISTORY, ev({ toAgent: "" }))).toThrowError(
      InvalidHandoffEventError,
    );
  });

  it("rejects non-finite ts", () => {
    expect(() => record(EMPTY_HANDOFF_HISTORY, ev({ ts: Number.NaN }))).toThrowError(
      InvalidHandoffEventError,
    );
  });

  it("rejects non-JSON-clonable payload (function)", () => {
    expect(() =>
      record(EMPTY_HANDOFF_HISTORY, ev({ payload: (() => 42) as unknown as never })),
    ).toThrowError(InvalidHandoffEventError);
  });

  it("accepts nested object payloads and deep-freezes them", () => {
    const payload = { outer: { inner: ["x", "y"] } };
    const h = record(EMPTY_HANDOFF_HISTORY, ev({ payload }));
    const stored = h.events[0]?.payload as { outer: { inner: string[] } };
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.outer)).toBe(true);
    expect(Object.isFrozen(stored.outer.inner)).toBe(true);
  });
});

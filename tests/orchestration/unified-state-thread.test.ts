import { describe, expect, it } from "vitest";
import {
  appendCheckpoint,
  appendEvent,
  countByKind,
  createThread,
  decisionsAcross,
  deserializeThread,
  diffThreads,
  errorsForTurn,
  eventsByTurn,
  forkThread,
  lastEventOfKind,
  serializeThread,
  type CheckpointEvent,
  type DecisionEvent,
  type ErrorEvent,
  type Event,
  type LearningEvent,
  type ToolCalledEvent,
  type ToolResultEvent,
  type TurnEndedEvent,
  type TurnStartedEvent,
  type UnifiedStateThread,
} from "../../src/orchestration/unified-state-thread.ts";

// ── Fixtures ────────────────────────────────────────────────────────

const turnStarted = (turnId: string, ts = 1): TurnStartedEvent => ({
  kind: "turn-started",
  ts,
  turnId,
  role: "user",
});

const toolCalled = (
  turnId: string,
  callId: string,
  toolName = "echo",
  ts = 2,
): ToolCalledEvent => ({
  kind: "tool-called",
  ts,
  turnId,
  toolName,
  input: { x: 1 },
  callId,
});

const toolResult = (
  turnId: string,
  callId: string,
  ts = 3,
): ToolResultEvent => ({
  kind: "tool-result",
  ts,
  turnId,
  callId,
  result: { ok: true },
  durationMs: 42,
});

const decision = (turnId: string, ts = 4): DecisionEvent => ({
  kind: "decision",
  ts,
  turnId,
  what: "use plan A",
  why: "lower latency",
  alternatives: ["plan B", "plan C"],
});

const errorEv = (turnId: string, ts = 5): ErrorEvent => ({
  kind: "error",
  ts,
  turnId,
  source: "tool:echo",
  message: "boom",
  recoverable: true,
});

const learning = (turnId: string, ts = 6): LearningEvent => ({
  kind: "learning",
  ts,
  turnId,
  fact: "user prefers short answers",
  confidence: 0.8,
});

const turnEnded = (turnId: string, ts = 7): TurnEndedEvent => ({
  kind: "turn-ended",
  ts,
  turnId,
  summary: "all good",
});

// ── createThread ────────────────────────────────────────────────────

describe("createThread", () => {
  it("creates an empty frozen thread with defaults", () => {
    const t = createThread();
    expect(t.events).toEqual([]);
    expect(typeof t.threadId).toBe("string");
    expect(t.threadId).toMatch(/^thr_/);
    expect(t.version).toBe(1);
    expect(Object.isFrozen(t)).toBe(true);
    expect(Object.isFrozen(t.events)).toBe(true);
  });

  it("respects explicit threadId / createdAt / version", () => {
    const t = createThread({
      threadId: "custom",
      createdAt: 12345,
      version: 7,
    });
    expect(t.threadId).toBe("custom");
    expect(t.createdAt).toBe(12345);
    expect(t.version).toBe(7);
  });

  it("seeds initial events and freezes them", () => {
    const ev = turnStarted("t1");
    const t = createThread({ initialEvents: [ev] });
    expect(t.events).toHaveLength(1);
    expect(Object.isFrozen(t.events[0])).toBe(true);
  });
});

// ── appendEvent immutability ────────────────────────────────────────

describe("appendEvent", () => {
  it("returns a NEW thread; the input thread is unchanged", () => {
    const t0 = createThread();
    const ev = turnStarted("t1");
    const t1 = appendEvent(t0, ev);
    expect(t0.events).toHaveLength(0);
    expect(t1.events).toHaveLength(1);
    expect(t1).not.toBe(t0);
    expect(t1.events).not.toBe(t0.events);
  });

  it("freezes the appended event and the new events array", () => {
    const t1 = appendEvent(createThread(), turnStarted("t1"));
    expect(Object.isFrozen(t1)).toBe(true);
    expect(Object.isFrozen(t1.events)).toBe(true);
    expect(Object.isFrozen(t1.events[0])).toBe(true);
  });

  it("preserves chronological insertion order", () => {
    let t = createThread();
    t = appendEvent(t, turnStarted("t1", 1));
    t = appendEvent(t, toolCalled("t1", "c1", "echo", 2));
    t = appendEvent(t, toolResult("t1", "c1", 3));
    t = appendEvent(t, turnEnded("t1", 4));
    expect(t.events.map((e) => e.kind)).toEqual([
      "turn-started",
      "tool-called",
      "tool-result",
      "turn-ended",
    ]);
  });
});

// ── Round-trip every event kind through serialize/deserialize ──────

describe("serialize / deserialize round-trip", () => {
  function buildFullThread(): UnifiedStateThread {
    let t = createThread({ threadId: "thr_full", createdAt: 100, version: 1 });
    t = appendEvent(t, turnStarted("t1", 1));
    t = appendEvent(t, toolCalled("t1", "c1", "search", 2));
    t = appendEvent(t, toolResult("t1", "c1", 3));
    t = appendEvent(t, decision("t1", 4));
    t = appendEvent(t, errorEv("t1", 5));
    t = appendEvent(t, learning("t1", 6));
    t = appendEvent(t, turnEnded("t1", 7));
    t = appendCheckpoint(t, "after-turn-1", 8);
    return t;
  }

  it("round-trips all 8 event kinds preserving order + payloads", () => {
    const original = buildFullThread();
    const json = serializeThread(original);
    const r = deserializeThread(json);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.thread.threadId).toBe("thr_full");
    expect(r.thread.createdAt).toBe(100);
    expect(r.thread.version).toBe(1);
    expect(r.thread.events.map((e) => e.kind)).toEqual([
      "turn-started",
      "tool-called",
      "tool-result",
      "decision",
      "error",
      "learning",
      "turn-ended",
      "checkpoint",
    ]);
    // Spot-check a few payload fields per kind.
    const dec = r.thread.events[3] as DecisionEvent;
    expect(dec.what).toBe("use plan A");
    expect(dec.alternatives).toEqual(["plan B", "plan C"]);
    const err = r.thread.events[4] as ErrorEvent;
    expect(err.recoverable).toBe(true);
    const learn = r.thread.events[5] as LearningEvent;
    expect(learn.confidence).toBe(0.8);
    const cp = r.thread.events[7] as CheckpointEvent;
    expect(cp.label).toBe("after-turn-1");
    expect(cp.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("freezes events and events array after deserialize", () => {
    const json = serializeThread(buildFullThread());
    const r = deserializeThread(json);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.isFrozen(r.thread)).toBe(true);
    expect(Object.isFrozen(r.thread.events)).toBe(true);
    expect(Object.isFrozen(r.thread.events[0])).toBe(true);
  });

  it("returns ok:false on malformed JSON instead of throwing", () => {
    const r = deserializeThread("{not-json");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/invalid JSON/);
  });

  it("returns ok:false when events array is missing", () => {
    const r = deserializeThread(
      JSON.stringify({ threadId: "x", createdAt: 1, version: 1 }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/events/);
  });

  it("returns ok:false when an event is structurally invalid", () => {
    const bad = {
      threadId: "x",
      createdAt: 1,
      version: 1,
      events: [{ kind: "turn-started", ts: 1 /* missing turnId+role */ }],
    };
    const r = deserializeThread(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/invalid event at index 0/);
  });

  it("returns ok:false when kind is unknown", () => {
    const bad = {
      threadId: "x",
      createdAt: 1,
      version: 1,
      events: [{ kind: "bogus", ts: 1, turnId: "t" }],
    };
    const r = deserializeThread(JSON.stringify(bad));
    expect(r.ok).toBe(false);
  });

  it("returns ok:false when input is not a string", () => {
    // @ts-expect-error — exercising runtime guard
    const r = deserializeThread(42);
    expect(r.ok).toBe(false);
  });
});

// ── Fork semantics ──────────────────────────────────────────────────

describe("forkThread", () => {
  function build(): UnifiedStateThread {
    let t = createThread({ threadId: "parent" });
    t = appendEvent(t, turnStarted("t1", 1));
    t = appendEvent(t, toolCalled("t1", "c1", "echo", 2));
    t = appendEvent(t, toolResult("t1", "c1", 3));
    return t;
  }

  it("creates a copy with a new threadId at the end by default", () => {
    const parent = build();
    const child = forkThread(parent);
    expect(child.threadId).not.toBe(parent.threadId);
    expect(child.events.length).toBe(parent.events.length);
    expect(child.events).not.toBe(parent.events);
  });

  it("truncates to the given index when atEventIndex is supplied", () => {
    const parent = build();
    const child = forkThread(parent, 1);
    expect(child.events).toHaveLength(1);
    expect(child.events[0].kind).toBe("turn-started");
  });

  it("clamps negative indices to 0 and oversized indices to length", () => {
    const parent = build();
    expect(forkThread(parent, -5).events).toHaveLength(0);
    expect(forkThread(parent, 999).events).toHaveLength(parent.events.length);
  });

  it("shared prefix is byte-identical; suffixes are independent", () => {
    const parent = build();
    const child = forkThread(parent, 2);
    // Suffix divergence: append different events to each.
    const parentNext = appendEvent(parent, turnEnded("t1", 4));
    const childNext = appendEvent(child, errorEv("t1", 4));
    // Parent untouched.
    expect(parent.events).toHaveLength(3);
    expect(parentNext.events).toHaveLength(4);
    expect(childNext.events).toHaveLength(3);
    // Shared prefix matches up to cut.
    for (let i = 0; i < 2; i++) {
      expect(parentNext.events[i]).toEqual(childNext.events[i]);
    }
    // Last events differ.
    expect(parentNext.events[3].kind).toBe("turn-ended");
    expect(childNext.events[2].kind).toBe("error");
  });

  it("the forked thread is frozen", () => {
    const child = forkThread(build(), 2);
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(child.events)).toBe(true);
  });
});

// ── Query helpers ───────────────────────────────────────────────────

describe("query helpers", () => {
  function buildMixed(): UnifiedStateThread {
    let t = createThread();
    t = appendEvent(t, turnStarted("t1", 1));
    t = appendEvent(t, toolCalled("t1", "c1", "a", 2));
    t = appendEvent(t, errorEv("t1", 3));
    t = appendEvent(t, turnEnded("t1", 4));
    t = appendEvent(t, turnStarted("t2", 5));
    t = appendEvent(t, decision("t2", 6));
    t = appendEvent(t, errorEv("t2", 7));
    t = appendEvent(t, errorEv("t2", 8));
    t = appendEvent(t, decision("t2", 9));
    t = appendEvent(t, turnEnded("t2", 10));
    return t;
  }

  it("eventsByTurn returns only events tagged with that turnId", () => {
    const t = buildMixed();
    const t1 = eventsByTurn(t, "t1");
    const t2 = eventsByTurn(t, "t2");
    expect(t1).toHaveLength(4);
    expect(t1.every((e) => "turnId" in e && e.turnId === "t1")).toBe(true);
    expect(t2).toHaveLength(6);
    expect(eventsByTurn(t, "missing")).toHaveLength(0);
  });

  it("lastEventOfKind returns the latest matching event or null", () => {
    const t = buildMixed();
    const lastDec = lastEventOfKind(t, "decision");
    expect(lastDec).not.toBeNull();
    expect(lastDec?.ts).toBe(9);
    const lastErr = lastEventOfKind(t, "error");
    expect(lastErr?.ts).toBe(8);
    const noCheckpoint = lastEventOfKind(t, "checkpoint");
    expect(noCheckpoint).toBeNull();
  });

  it("countByKind tallies every event kind", () => {
    const t = buildMixed();
    const counts = countByKind(t);
    expect(counts["turn-started"]).toBe(2);
    expect(counts["tool-called"]).toBe(1);
    expect(counts["tool-result"]).toBe(0);
    expect(counts.decision).toBe(2);
    expect(counts.error).toBe(3);
    expect(counts.learning).toBe(0);
    expect(counts["turn-ended"]).toBe(2);
    expect(counts.checkpoint).toBe(0);
    expect(Object.isFrozen(counts)).toBe(true);
  });

  it("errorsForTurn returns only error events for that turn", () => {
    const t = buildMixed();
    expect(errorsForTurn(t, "t1")).toHaveLength(1);
    expect(errorsForTurn(t, "t2")).toHaveLength(2);
    expect(errorsForTurn(t, "absent")).toHaveLength(0);
    for (const e of errorsForTurn(t, "t2")) {
      expect(e.kind).toBe("error");
      expect(e.turnId).toBe("t2");
    }
  });

  it("decisionsAcross collects every decision regardless of turn", () => {
    const t = buildMixed();
    const decisions = decisionsAcross(t);
    expect(decisions).toHaveLength(2);
    expect(decisions.every((d) => d.kind === "decision")).toBe(true);
  });
});

// ── Diff ────────────────────────────────────────────────────────────

describe("diffThreads", () => {
  function baseline(): UnifiedStateThread {
    let t = createThread({ threadId: "base", createdAt: 0 });
    t = appendEvent(t, turnStarted("t1", 1));
    t = appendEvent(t, toolCalled("t1", "c1", "a", 2));
    t = appendEvent(t, toolResult("t1", "c1", 3));
    return t;
  }

  it("identical threads have full common prefix and isPrefix=true", () => {
    const a = baseline();
    const b = baseline();
    // Force same threadId/createdAt so events are identical.
    const diff = diffThreads(a, b);
    expect(diff.commonPrefix).toBe(3);
    expect(diff.divergences.a).toBe(3);
    expect(diff.divergences.b).toBe(3);
    expect(diff.isPrefix).toBe(true);
  });

  it("identifies divergence index when threads differ mid-stream", () => {
    const a = baseline();
    const b0 = baseline();
    const aNext = appendEvent(a, errorEv("t1", 4));
    const bNext = appendEvent(b0, decision("t1", 4));
    const diff = diffThreads(aNext, bNext);
    expect(diff.commonPrefix).toBe(3);
    expect(diff.divergences.a).toBe(3);
    expect(diff.divergences.b).toBe(3);
    expect(diff.isPrefix).toBe(false);
  });

  it("isPrefix=true when one thread is a strict prefix of the other", () => {
    const short = baseline();
    const long = appendEvent(short, turnEnded("t1", 4));
    const diff = diffThreads(short, long);
    expect(diff.commonPrefix).toBe(3);
    expect(diff.isPrefix).toBe(true);
  });

  it("empty threads diff to commonPrefix 0 and isPrefix true", () => {
    const a = createThread();
    const b = createThread();
    const diff = diffThreads(a, b);
    expect(diff.commonPrefix).toBe(0);
    expect(diff.isPrefix).toBe(true);
  });

  it("forked threads share the prefix exactly", () => {
    const parent = baseline();
    const child = forkThread(parent, 2);
    const diff = diffThreads(parent, child);
    expect(diff.commonPrefix).toBe(2);
    expect(diff.isPrefix).toBe(true);
  });
});

// ── Checkpoint determinism ──────────────────────────────────────────

describe("appendCheckpoint", () => {
  function buildPair(): readonly [UnifiedStateThread, UnifiedStateThread] {
    let a = createThread({ threadId: "A", createdAt: 0 });
    let b = createThread({ threadId: "B", createdAt: 999 });
    const events: readonly Event[] = [
      turnStarted("t1", 1),
      toolCalled("t1", "c1", "echo", 2),
      toolResult("t1", "c1", 3),
      decision("t1", 4),
    ];
    for (const e of events) {
      a = appendEvent(a, e);
      b = appendEvent(b, e);
    }
    return [a, b];
  }

  it("appends a frozen checkpoint event with sha256 hex hash", () => {
    const [a] = buildPair();
    const ck = appendCheckpoint(a, "phase-1", 100);
    const last = ck.events[ck.events.length - 1] as CheckpointEvent;
    expect(last.kind).toBe("checkpoint");
    expect(last.label).toBe("phase-1");
    expect(last.ts).toBe(100);
    expect(last.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(last)).toBe(true);
  });

  it("produces identical hashes for threads with identical event content", () => {
    const [a, b] = buildPair();
    const ckA = appendCheckpoint(a, "p", 1);
    const ckB = appendCheckpoint(b, "p", 2);
    const lastA = ckA.events[ckA.events.length - 1] as CheckpointEvent;
    const lastB = ckB.events[ckB.events.length - 1] as CheckpointEvent;
    expect(lastA.hash).toBe(lastB.hash);
  });

  it("produces different hashes when content diverges", () => {
    const [a] = buildPair();
    const aDiv = appendEvent(a, errorEv("t1", 5));
    const ckA = appendCheckpoint(a, "p", 1);
    const ckB = appendCheckpoint(aDiv, "p", 1);
    const lastA = ckA.events[ckA.events.length - 1] as CheckpointEvent;
    const lastB = ckB.events[ckB.events.length - 1] as CheckpointEvent;
    expect(lastA.hash).not.toBe(lastB.hash);
  });

  it("checkpoint events do not perturb the hash of later checkpoints", () => {
    // Adding a checkpoint, then another checkpoint with no business
    // events in between, must still yield the same digest as if no
    // intermediate checkpoint had been appended (hash excludes
    // checkpoint events from its prefix input).
    const [a] = buildPair();
    const oneCk = appendCheckpoint(a, "first", 100);
    const twoCk = appendCheckpoint(oneCk, "second", 101);
    const lastFirst = oneCk.events[oneCk.events.length - 1] as CheckpointEvent;
    const lastSecond = twoCk.events[twoCk.events.length - 1] as CheckpointEvent;
    expect(lastFirst.hash).toBe(lastSecond.hash);
  });
});

// ── Caller-supplied frozen-event protection ─────────────────────────

describe("immutability protection", () => {
  it("throws or silently fails when mutating a frozen event in strict mode", () => {
    const t = appendEvent(createThread(), turnStarted("t1"));
    const ev = t.events[0];
    // In strict mode (TS files compile to strict by default), this
    // throws. We tolerate either throw or no-op since vitest may
    // run in either mode — the invariant we care about is that the
    // event remains unchanged.
    try {
      // @ts-expect-error — testing runtime freeze
      ev.turnId = "mutated";
    } catch {
      /* expected in strict mode */
    }
    expect((ev as TurnStartedEvent).turnId).toBe("t1");
  });

  it("appending to a frozen thread does not mutate the original", () => {
    const t0 = createThread();
    const t1 = appendEvent(t0, turnStarted("t1"));
    const t2 = appendEvent(t1, turnEnded("t1"));
    expect(t0.events).toHaveLength(0);
    expect(t1.events).toHaveLength(1);
    expect(t2.events).toHaveLength(2);
  });
});

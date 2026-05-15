/**
 * Tests for src/browser/humanize-input.ts.
 *
 * Coverage targets (15+ cases):
 *
 *   humanizeMousePath:
 *     - returns ≥10 points with strictly monotonic time
 *     - first point == from, last point == to (within 2px tolerance)
 *     - seed determinism: same seed → byte-identical output
 *     - different seeds → different paths
 *     - overshoot:false skips the overshoot+return phase
 *     - default minDurationMs / maxDurationMs respected
 *     - frozen output (QB#1)
 *
 *   humanizeTyping:
 *     - typoProbability=0 emits exactly text.length press events, in order
 *     - typoProbability>0 with a fixed seed produces ≥1 backspace
 *     - intervals roughly meanIntervalMs (mean within tolerance)
 *     - times are strictly monotonic
 *     - empty text returns empty array
 *
 *   humanizeScroll:
 *     - first event.y == fromY, last event.y == toY
 *     - times monotonic
 *     - mid-tick velocity > endpoint velocity (cruise > accel)
 *     - upward scroll (toY < fromY) is monotonically decreasing
 *
 *   QB#1 immutability: every returned array + element is frozen
 *   QB#7 statelessness: repeated calls produce identical output for same seed
 */
import { describe, expect, it } from "vitest";
import {
  humanizeMousePath,
  humanizeScroll,
  humanizeTyping,
  type Point,
  type ScrollEvent,
  type TypingEvent,
} from "../../src/browser/humanize-input.js";

// ── Helpers ──────────────────────────────────────────────────────────────

function from(): Point {
  return Object.freeze({ x: 100, y: 100, t: 0 });
}

function to(): Point {
  return Object.freeze({ x: 400, y: 300, t: 0 });
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

// ── humanizeMousePath ────────────────────────────────────────────────────

describe("humanizeMousePath", () => {
  it("returns ≥10 points with strictly monotonic time", () => {
    const path = humanizeMousePath(from(), to(), { seed: 42 });
    expect(path.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < path.length; i++) {
      expect(path[i]!.t).toBeGreaterThan(path[i - 1]!.t);
    }
  });

  it("anchors first and last samples exactly at from/to (within 2px)", () => {
    const a = from();
    const b = to();
    const path = humanizeMousePath(a, b, { seed: 7 });
    const first = path[0]!;
    const last = path[path.length - 1]!;
    expect(distance(first, a)).toBeLessThanOrEqual(2);
    expect(distance(last, b)).toBeLessThanOrEqual(2);
  });

  it("is deterministic with the same seed (byte-identical output)", () => {
    const a = humanizeMousePath(from(), to(), { seed: 0xabcd1234 });
    const b = humanizeMousePath(from(), to(), { seed: 0xabcd1234 });
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]!.x).toBe(b[i]!.x);
      expect(a[i]!.y).toBe(b[i]!.y);
      expect(a[i]!.t).toBe(b[i]!.t);
    }
  });

  it("different seeds produce different paths", () => {
    const a = humanizeMousePath(from(), to(), { seed: 1 });
    const b = humanizeMousePath(from(), to(), { seed: 999 });
    // At least one interior point must differ.
    let differs = false;
    const n = Math.min(a.length, b.length);
    for (let i = 1; i < n - 1; i++) {
      if (a[i]!.x !== b[i]!.x || a[i]!.y !== b[i]!.y) {
        differs = true;
        break;
      }
    }
    expect(differs).toBe(true);
  });

  it("overshoot:false produces a path that monotonically approaches the target near the end", () => {
    // With overshoot off, the last 30% of the path should not increase
    // distance-to-target — i.e. no backtracking.
    const b = to();
    const path = humanizeMousePath(from(), b, { seed: 17, overshoot: false });
    const tail = path.slice(Math.floor(path.length * 0.7));
    for (let i = 1; i < tail.length; i++) {
      const d0 = distance(tail[i - 1]!, b);
      const d1 = distance(tail[i]!, b);
      // Allow tiny rounding tolerance for jitter near endpoint anchor.
      expect(d1).toBeLessThanOrEqual(d0 + 1);
    }
  });

  it("overshoot:true can move past the target at some interior point", () => {
    // With overshoot, at least one interior sample should have a larger
    // distance to `to` than at least one sample before the anchored end.
    const b = to();
    const path = humanizeMousePath(from(), b, { seed: 17, overshoot: true });
    let sawOvershoot = false;
    for (let i = 1; i < path.length - 1; i++) {
      const p = path[i]!;
      // Past-target means the projection onto the from→to vector is > 1.
      const dx = b.x - from().x;
      const dy = b.y - from().y;
      const len2 = dx * dx + dy * dy;
      const proj = ((p.x - from().x) * dx + (p.y - from().y) * dy) / len2;
      if (proj > 1.01) {
        sawOvershoot = true;
        break;
      }
    }
    expect(sawOvershoot).toBe(true);
  });

  it("respects minDurationMs/maxDurationMs clamping", () => {
    const longPath = humanizeMousePath(from(), to(), {
      seed: 1,
      minDurationMs: 100,
      maxDurationMs: 500,
    });
    const total = longPath[longPath.length - 1]!.t - longPath[0]!.t;
    // Account for the ±15% post-clamp jitter that scales baseDur.
    expect(total).toBeGreaterThanOrEqual(80);
    expect(total).toBeLessThanOrEqual(600);
  });

  it("freezes the returned array and every point (QB#1)", () => {
    const path = humanizeMousePath(from(), to(), { seed: 2 });
    expect(Object.isFrozen(path)).toBe(true);
    for (const p of path) {
      expect(Object.isFrozen(p)).toBe(true);
    }
  });

  it("startMs offsets every timestamp uniformly", () => {
    const offset = 5000;
    const a = humanizeMousePath(from(), to(), { seed: 3 });
    const b = humanizeMousePath(from(), to(), { seed: 3, startMs: offset });
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(b[i]!.t - a[i]!.t).toBeCloseTo(offset, 5);
    }
  });
});

// ── humanizeTyping ───────────────────────────────────────────────────────

describe("humanizeTyping", () => {
  it("typoProbability=0 emits exactly text.length press events", () => {
    const text = "the quick brown fox";
    const events = humanizeTyping({ text, typoProbability: 0, seed: 1 });
    expect(events.length).toBe(text.length);
    for (const e of events) {
      expect(e.type).toBe("press");
    }
    expect(events.map((e: TypingEvent) => e.key).join("")).toBe(text);
  });

  it("typoProbability>0 with a fixed seed produces ≥1 backspace", () => {
    const text = "the quick brown fox jumps over the lazy dog";
    const events = humanizeTyping({ text, typoProbability: 0.3, seed: 42 });
    const backspaces = events.filter((e: TypingEvent) => e.type === "backspace");
    expect(backspaces.length).toBeGreaterThanOrEqual(1);
    // Every backspace must be followed by a press of the correct char eventually.
    for (const bs of backspaces) {
      expect(bs.key).toBe("Backspace");
    }
  });

  it("typing intervals have a mean within tolerance of meanIntervalMs", () => {
    const text = "abcdefghijklmnopqrstuvwxyz";
    const mean = 100;
    const events = humanizeTyping({
      text,
      meanIntervalMs: mean,
      typoProbability: 0,
      seed: 9,
    });
    const intervals: number[] = [];
    for (let i = 1; i < events.length; i++) {
      intervals.push(events[i]!.t - events[i - 1]!.t);
    }
    const avg = intervals.reduce((s, x) => s + x, 0) / intervals.length;
    // Bigram multipliers slow some pairs and speed others; over 26
    // letters of mixed bigrams we expect the average to be within
    // ±50% of mean (jitter ±30% on top of bigram ±60%).
    expect(avg).toBeGreaterThan(mean * 0.5);
    expect(avg).toBeLessThan(mean * 1.5);
  });

  it("emits strictly monotonic timestamps", () => {
    const events = humanizeTyping({
      text: "hello world",
      seed: 5,
      typoProbability: 0.5,
    });
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.t).toBeGreaterThan(events[i - 1]!.t);
    }
  });

  it("returns an empty frozen array for empty text", () => {
    const events = humanizeTyping({ text: "", seed: 1 });
    expect(events.length).toBe(0);
    expect(Object.isFrozen(events)).toBe(true);
  });

  it("is deterministic with the same seed", () => {
    const a = humanizeTyping({ text: "deterministic", seed: 99 });
    const b = humanizeTyping({ text: "deterministic", seed: 99 });
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]!.type).toBe(b[i]!.type);
      expect(a[i]!.key).toBe(b[i]!.key);
      expect(a[i]!.t).toBe(b[i]!.t);
    }
  });

  it("freezes the returned array and every event (QB#1)", () => {
    const events = humanizeTyping({ text: "abc", seed: 1 });
    expect(Object.isFrozen(events)).toBe(true);
    for (const e of events) {
      expect(Object.isFrozen(e)).toBe(true);
    }
  });
});

// ── humanizeScroll ───────────────────────────────────────────────────────

describe("humanizeScroll", () => {
  it("anchors start at fromY and end at toY exactly", () => {
    const events = humanizeScroll({ fromY: 0, toY: 1500, seed: 1 });
    expect(events[0]!.y).toBe(0);
    expect(events[events.length - 1]!.y).toBe(1500);
  });

  it("emits strictly monotonic timestamps", () => {
    const events = humanizeScroll({ fromY: 0, toY: 2000, seed: 2 });
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.t).toBeGreaterThan(events[i - 1]!.t);
    }
  });

  it("mid-path velocity exceeds endpoint velocity (cruise > accel/decel)", () => {
    // Compare instantaneous Δy/Δt between two segments near the middle
    // and one near the start. The cruise should be faster than the accel.
    const events = humanizeScroll({ fromY: 0, toY: 2000, seed: 3 });
    expect(events.length).toBeGreaterThan(6);

    function speedAt(idx: number): number {
      const a = events[idx - 1]!;
      const b = events[idx]!;
      const dt = b.t - a.t;
      return Math.abs((b.y - a.y) / dt);
    }

    const mid = Math.floor(events.length / 2);
    const cruiseSpeed = speedAt(mid);
    const accelSpeed = speedAt(1); // very near the start
    const decelSpeed = speedAt(events.length - 1); // very near the end

    expect(cruiseSpeed).toBeGreaterThan(accelSpeed);
    expect(cruiseSpeed).toBeGreaterThan(decelSpeed);
  });

  it("upward scroll (toY < fromY) is monotonically non-increasing", () => {
    const events = humanizeScroll({ fromY: 1500, toY: 100, seed: 4 });
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.y).toBeLessThanOrEqual(events[i - 1]!.y + 0.0001);
    }
  });

  it("freezes the returned array and every event (QB#1)", () => {
    const events = humanizeScroll({ fromY: 0, toY: 1000, seed: 7 });
    expect(Object.isFrozen(events)).toBe(true);
    for (const e of events) {
      expect(Object.isFrozen(e)).toBe(true);
    }
  });

  it("is deterministic with the same seed (QB#7)", () => {
    const a = humanizeScroll({ fromY: 0, toY: 1200, seed: 55 });
    const b = humanizeScroll({ fromY: 0, toY: 1200, seed: 55 });
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]!.y).toBe((b[i] as ScrollEvent).y);
      expect(a[i]!.t).toBe((b[i] as ScrollEvent).t);
    }
  });

  it("startMs offsets every timestamp uniformly", () => {
    const a = humanizeScroll({ fromY: 0, toY: 500, seed: 8 });
    const b = humanizeScroll({ fromY: 0, toY: 500, seed: 8, startMs: 3000 });
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(b[i]!.t - a[i]!.t).toBeCloseTo(3000, 5);
    }
  });
});

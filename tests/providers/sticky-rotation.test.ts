import { describe, it, expect } from "vitest";
import { StickyRotation } from "../../src/providers/sticky-rotation.js";

describe("StickyRotation — sticky cache-locality semantics", () => {
  it("returns the same item for the first (stickyLimit - 1) calls", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 5 });
    // Calls 1..4 must all return "a" (stickyLimit=5 means advance on the
    // 5th call AFTER returning).
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a");
  });

  it("advances on the stickyLimit-th call (returns 'a' that call, then 'b')", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 3 });
    // Mirrors the source pattern: nextUseCount >= limit advances the
    // index AFTER returning the current item.
    expect(r.next()).toBe("a"); // use 1
    expect(r.next()).toBe("a"); // use 2
    expect(r.next()).toBe("a"); // use 3 — advance fires after return
    expect(r.next()).toBe("b"); // first call on new slot
  });

  it("uses default stickyLimit of 10 when not provided", () => {
    const r = new StickyRotation({ items: ["a", "b"] });
    for (let i = 0; i < 10; i++) {
      expect(r.next()).toBe("a");
    }
    expect(r.next()).toBe("b");
  });

  it("forceRotate immediately advances and resets the use counter", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 5 });
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a");
    r.forceRotate();
    // Should now serve "b" for a full sticky window from scratch, not
    // continue "a"'s remaining budget.
    expect(r.next()).toBe("b");
    expect(r.stats().usesRemaining).toBe(4); // 5 - 1 consumed
    expect(r.stats().rotationCount).toBe(1);
  });

  it("cycles back to the first item after a full rotation", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 1 });
    // stickyLimit=1: advance on every call.
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("b");
    expect(r.next()).toBe("c");
    expect(r.next()).toBe("a"); // wrapped
    expect(r.next()).toBe("b");
  });

  it("peek does not consume a use", () => {
    const r = new StickyRotation({ items: ["a", "b"], stickyLimit: 3 });
    // Peek 100 times; should never affect rotation.
    for (let i = 0; i < 100; i++) {
      expect(r.peek()).toBe("a");
    }
    expect(r.stats().usesRemaining).toBe(3);
    // First real next still returns "a" and consumes one.
    expect(r.next()).toBe("a");
    expect(r.stats().usesRemaining).toBe(2);
  });

  it("stats returns an accurate immutable snapshot", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 4 });
    expect(r.stats()).toEqual({
      current: "a",
      usesRemaining: 4,
      rotationCount: 0,
    });
    r.next();
    expect(r.stats()).toEqual({
      current: "a",
      usesRemaining: 3,
      rotationCount: 0,
    });
    // Mutating the returned snapshot must not affect the instance.
    const snap = r.stats() as { current: string; usesRemaining: number; rotationCount: number };
    snap.usesRemaining = 9999;
    expect(r.stats().usesRemaining).toBe(3);
  });

  it("throws on an empty items array", () => {
    expect(() => new StickyRotation({ items: [] })).toThrow(/non-empty/);
  });

  it("respects items order (does not sort or shuffle)", () => {
    const r = new StickyRotation({
      items: ["zeta", "alpha", "mike"],
      stickyLimit: 1,
    });
    expect(r.next()).toBe("zeta");
    expect(r.next()).toBe("alpha");
    expect(r.next()).toBe("mike");
  });

  it("handles a single-item array by always returning the same value", () => {
    const r = new StickyRotation({ items: ["solo"], stickyLimit: 3 });
    for (let i = 0; i < 50; i++) {
      expect(r.next()).toBe("solo");
    }
    // forceRotate on a single-item array must still wrap to itself.
    r.forceRotate();
    expect(r.next()).toBe("solo");
    // rotationCount should reflect both natural advances and forceRotate.
    // 50 next() calls with stickyLimit=3 advance every 3rd: floor(50/3)=16.
    // Plus 1 forceRotate. Then 1 more next() doesn't advance.
    expect(r.stats().rotationCount).toBe(17);
  });

  it("preserves rotationKey verbatim and defaults to undefined", () => {
    const tagged = new StickyRotation({
      items: ["a", "b"],
      rotationKey: "anthropic-pool-1",
    });
    expect(tagged.rotationKey).toBe("anthropic-pool-1");

    const untagged = new StickyRotation({ items: ["a", "b"] });
    expect(untagged.rotationKey).toBeUndefined();
  });

  it("normalises invalid stickyLimit to 1 (defensive fallback)", () => {
    // Zero, negative, NaN, Infinity all collapse to per-request rotation.
    const zero = new StickyRotation({ items: ["a", "b"], stickyLimit: 0 });
    expect(zero.stickyLimit).toBe(1);
    expect(zero.next()).toBe("a");
    expect(zero.next()).toBe("b"); // advanced after 1 use

    const neg = new StickyRotation({ items: ["a", "b"], stickyLimit: -5 });
    expect(neg.stickyLimit).toBe(1);

    const nan = new StickyRotation({ items: ["a", "b"], stickyLimit: NaN });
    expect(nan.stickyLimit).toBe(1);

    const inf = new StickyRotation({
      items: ["a", "b"],
      stickyLimit: Number.POSITIVE_INFINITY,
    });
    expect(inf.stickyLimit).toBe(1);
  });

  it("floors fractional stickyLimit values", () => {
    const r = new StickyRotation({ items: ["a", "b"], stickyLimit: 3.9 });
    expect(r.stickyLimit).toBe(3);
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a");
    expect(r.next()).toBe("a"); // 3rd use triggers advance after return
    expect(r.next()).toBe("b");
  });

  it("rotationCount tracks both natural advances and forceRotate", () => {
    const r = new StickyRotation({ items: ["a", "b", "c"], stickyLimit: 2 });
    expect(r.stats().rotationCount).toBe(0);
    r.next(); // use 1
    r.next(); // use 2 — natural advance
    expect(r.stats().rotationCount).toBe(1);
    r.forceRotate(); // forced advance
    expect(r.stats().rotationCount).toBe(2);
    r.next(); // use 1 on new slot
    r.next(); // use 2 — natural advance
    expect(r.stats().rotationCount).toBe(3);
  });
});

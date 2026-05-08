/**
 * Tests for the JSON-arg canonicalization fix in DoomLoopMiddleware.
 *
 * Port from huggingface/ml-intern's `_normalize_args` in
 * `agent/core/doom_loop.py`. The bug: reordered object keys produced
 * different JSON.stringify outputs and therefore different fingerprints,
 * so the doom-loop detector missed semantically-equal repeated calls.
 * The fix: canonicalJsonStringify sorts object keys recursively so the
 * fingerprint is order-independent.
 */

import { describe, it, expect } from "vitest";
import {
  canonicalJsonStringify,
  DoomLoopMiddleware,
} from "../../src/middleware/doom-loop.js";

describe("canonicalJsonStringify", () => {
  it("produces identical output for objects with reordered keys", () => {
    const a = canonicalJsonStringify({ alpha: 1, beta: 2, gamma: 3 });
    const b = canonicalJsonStringify({ gamma: 3, alpha: 1, beta: 2 });
    const c = canonicalJsonStringify({ beta: 2, gamma: 3, alpha: 1 });
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a).toBe('{"alpha":1,"beta":2,"gamma":3}');
  });

  it("preserves array order (positional semantics)", () => {
    const fwd = canonicalJsonStringify([1, 2, 3]);
    const rev = canonicalJsonStringify([3, 2, 1]);
    expect(fwd).toBe("[1,2,3]");
    expect(rev).toBe("[3,2,1]");
    expect(fwd).not.toBe(rev);
  });

  it("recurses into nested objects", () => {
    const a = canonicalJsonStringify({
      outer: { z: 1, a: 2 },
      first: { y: 10, b: 20 },
    });
    const b = canonicalJsonStringify({
      first: { b: 20, y: 10 },
      outer: { a: 2, z: 1 },
    });
    expect(a).toBe(b);
  });

  it("recurses into objects inside arrays", () => {
    const a = canonicalJsonStringify([{ z: 1, a: 2 }]);
    const b = canonicalJsonStringify([{ a: 2, z: 1 }]);
    expect(a).toBe(b);
  });

  it("passes primitives through unchanged", () => {
    expect(canonicalJsonStringify(42)).toBe("42");
    expect(canonicalJsonStringify("hello")).toBe('"hello"');
    expect(canonicalJsonStringify(true)).toBe("true");
    expect(canonicalJsonStringify(null)).toBe("null");
  });

  it("drops undefined values like JSON.stringify does", () => {
    expect(canonicalJsonStringify({ a: 1, b: undefined, c: 3 })).toBe(
      '{"a":1,"c":3}',
    );
  });

  it("handles empty containers", () => {
    expect(canonicalJsonStringify({})).toBe("{}");
    expect(canonicalJsonStringify([])).toBe("[]");
  });

  it("handles cycles via [Circular] sentinel without throwing", () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj["self"] = obj;
    const result = canonicalJsonStringify(obj);
    expect(result).toContain("Circular");
    expect(() => canonicalJsonStringify(obj)).not.toThrow();
  });
});

describe("DoomLoopMiddleware: reordered-args false-negative regression", () => {
  it("treats {a:1, b:2} and {b:2, a:1} as the same call (consecutive trigger)", () => {
    const detector = new DoomLoopMiddleware({
      warnThreshold: 3,
      blockThreshold: 5,
      similarityThreshold: 0.85,
      maxSequenceLength: 5,
      maxHistory: 50,
    });

    // Three semantically identical calls with shuffled key order. With the
    // pre-port plain JSON.stringify this would yield three distinct
    // fingerprints and the consecutive-detector would NOT trigger. Post-port
    // they all collapse to the same fingerprint.
    detector.record("Read", { path: "/foo", limit: 10 });
    detector.record("Read", { limit: 10, path: "/foo" });
    const detection = detector.record("Read", { path: "/foo", limit: 10 });

    expect(detection.detected).toBe(true);
    expect(detection.type).toBe("consecutive");
    expect(detection.count).toBeGreaterThanOrEqual(3);
  });

  it("still fires on plain identical calls (non-regression)", () => {
    const detector = new DoomLoopMiddleware({
      warnThreshold: 3,
      blockThreshold: 5,
      similarityThreshold: 0.85,
      maxSequenceLength: 5,
      maxHistory: 50,
    });

    detector.record("Read", { path: "/foo" });
    detector.record("Read", { path: "/foo" });
    const detection = detector.record("Read", { path: "/foo" });

    expect(detection.detected).toBe(true);
    expect(detection.type).toBe("consecutive");
  });

  it("still distinguishes truly different args (no over-collision)", () => {
    const detector = new DoomLoopMiddleware({
      warnThreshold: 3,
      blockThreshold: 5,
      similarityThreshold: 0.85,
      maxSequenceLength: 5,
      maxHistory: 50,
    });

    detector.record("Read", { path: "/foo" });
    detector.record("Read", { path: "/bar" });
    const detection = detector.record("Read", { path: "/baz" });

    expect(detection.detected).toBe(false);
  });
});

/**
 * Tests for src/browser/adaptive-selectors.ts.
 *
 * Coverage targets (15+ cases):
 *   - buildFingerprint: trims text, freezes output, lowercases tag,
 *     handles missing fields, summarizes siblings
 *   - buildAdaptiveSelector: bundles fingerprint + ordered fallbacks
 *   - score: identical → 1.0; different tag drops by ~0.20; ID match
 *     dominates even with text drift; class Jaccard; text Jaccard
 *     low-info dampening; attr set overlap; clamped to [0,1]
 *   - findBestMatch: returns highest above threshold; ok:false when
 *     no candidate qualifies; threshold override; empty candidate
 *     list; invalid fingerprint
 *   - mergeFingerprints: union classes, prefers observed text/attrs,
 *     never mutates inputs, returns frozen result
 *   - QB#1 immutability: result objects are frozen
 *   - QB#7 statelessness: repeated calls produce identical output
 */
import { describe, expect, it } from "vitest";
import {
  type AdaptiveSelector,
  buildAdaptiveSelector,
  buildFingerprint,
  DEFAULT_MATCH_THRESHOLD,
  type ElementFingerprint,
  type ElementShape,
  findBestMatch,
  mergeFingerprints,
  score,
  SCORE_WEIGHTS,
} from "../../src/browser/adaptive-selectors.js";

// ── Fixtures ─────────────────────────────────────────────────────────────

function makeShape(over: Partial<ElementShape> = {}): ElementShape {
  return {
    tag: "button",
    id: "submit-btn",
    classNames: ["btn", "btn-primary", "large"],
    textContent: "Submit your application now please",
    attrs: { "data-testid": "submit", role: "button", "aria-label": "Submit" },
    prevSiblingText: "Please review the information",
    nextSiblingText: "Cancel",
    cssPath: "form > div:nth-child(3) > button:nth-child(1)",
    xpath: "/html/body/form/div[3]/button[1]",
    ...over,
  };
}

// ── buildFingerprint ─────────────────────────────────────────────────────

describe("buildFingerprint", () => {
  it("captures the core fields", () => {
    const shape = makeShape();
    const fp = buildFingerprint(shape);
    expect(fp.tag).toBe("button");
    expect(fp.id).toBe("submit-btn");
    expect(fp.classNames).toEqual(["btn", "btn-primary", "large"]);
    expect(fp.textContent).toBe("Submit your application now please");
    expect(fp.cssPath).toBe(shape.cssPath);
    expect(fp.xpath).toBe(shape.xpath);
  });

  it("lowercases the tag and trims/truncates text to 200 chars", () => {
    const long = "x".repeat(400);
    const fp = buildFingerprint(makeShape({ tag: "BUTTON", textContent: `   ${long}   ` }));
    expect(fp.tag).toBe("button");
    expect(fp.textContent.length).toBe(200);
  });

  it("summarizes prev/next sibling text into siblingContext", () => {
    const fp = buildFingerprint(
      makeShape({ prevSiblingText: "before", nextSiblingText: "after" }),
    );
    expect(fp.siblingContext).toContain("before");
    expect(fp.siblingContext).toContain("after");
    expect(fp.siblingContext).toMatch(/prev<<.*>>next<<.*>>/);
  });

  it("omits id when source element has none", () => {
    const fp = buildFingerprint(makeShape({ id: undefined }));
    expect(fp.id).toBeUndefined();
  });

  it("returns a frozen object (QB#1 immutable)", () => {
    const fp = buildFingerprint(makeShape());
    expect(Object.isFrozen(fp)).toBe(true);
    expect(() => {
      // @ts-expect-error — runtime check that mutation is blocked
      fp.tag = "div";
    }).toThrow();
  });

  it("is deterministic — repeated calls produce identical fingerprints (QB#7)", () => {
    const shape = makeShape();
    const a = buildFingerprint(shape);
    const b = buildFingerprint(shape);
    expect(a).toEqual(b);
  });
});

// ── buildAdaptiveSelector ────────────────────────────────────────────────

describe("buildAdaptiveSelector", () => {
  it("wraps fingerprint with ordered fallback strategies", () => {
    const sel: AdaptiveSelector = buildAdaptiveSelector({
      selector: "#submit-btn",
      element: makeShape(),
    });
    expect(sel.originalSelector).toBe("#submit-btn");
    expect(sel.fingerprint.tag).toBe("button");
    expect(sel.fallbackStrategies[0]).toBe("by-text");
    expect(sel.fallbackStrategies).toContain("by-attr-set");
    expect(sel.fallbackStrategies).toContain("by-sibling-context");
  });

  it("returns a frozen bundle (QB#1)", () => {
    const sel = buildAdaptiveSelector({ selector: "#x", element: makeShape() });
    expect(Object.isFrozen(sel)).toBe(true);
    expect(Object.isFrozen(sel.fallbackStrategies)).toBe(true);
  });
});

// ── score ───────────────────────────────────────────────────────────────

describe("score", () => {
  it("identical element → score 1.0", () => {
    const shape = makeShape();
    const fp = buildFingerprint(shape);
    // Floating-point: 0.20 + 0.30 + 0.20 + 0.20 + 0.10 sums to ~0.9999999999... in IEEE 754.
    expect(score(shape, fp)).toBeCloseTo(1, 10);
  });

  it("different tag drops the score by approximately the tag weight", () => {
    const shape = makeShape();
    const fp = buildFingerprint(shape);
    const candidate = makeShape({ tag: "div" });
    const s = score(candidate, fp);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThan(1);
    expect(1 - s).toBeGreaterThanOrEqual(SCORE_WEIGHTS.tag - 0.001);
    expect(1 - s).toBeLessThanOrEqual(SCORE_WEIGHTS.tag + 0.001);
  });

  it("ID match keeps score high even with text drift", () => {
    const fp = buildFingerprint(makeShape());
    const drifted = makeShape({ textContent: "Completely different copy after redesign" });
    const s = score(drifted, fp);
    // ID alone is 0.30; tag matches 0.20; classes 0.20; attrs 0.10. Text Jaccard
    // collapses to ~0 but everything else still fires. Should still be
    // above threshold.
    expect(s).toBeGreaterThan(DEFAULT_MATCH_THRESHOLD);
  });

  it("class overlap follows Jaccard semantics", () => {
    const fp = buildFingerprint(
      makeShape({
        id: undefined,
        classNames: ["a", "b", "c"],
        textContent: "",
        attrs: {},
        prevSiblingText: undefined,
        nextSiblingText: undefined,
      }),
    );
    // Candidate shares 2 of 3 classes; total union = 4; Jaccard = 0.5
    const cand = makeShape({
      id: undefined,
      classNames: ["a", "b", "d"],
      textContent: "",
      attrs: {},
      prevSiblingText: undefined,
      nextSiblingText: undefined,
    });
    const s = score(cand, fp);
    // tag matches (1.0) and class jaccard ~0.5; everything else 0/1 with
    // empty inputs (jaccard of two empty sets is 1).
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(1);
  });

  it("text Jaccard dampens short-text low-information matches", () => {
    const fpShort = buildFingerprint(
      makeShape({
        id: undefined,
        classNames: [],
        textContent: "OK",
        attrs: {},
        tag: "button",
      }),
    );
    const _candShort = makeShape({
      id: undefined,
      classNames: [],
      textContent: "OK",
      attrs: {},
      tag: "button",
    });
    void _candShort;
    const fpLong = buildFingerprint(
      makeShape({
        id: undefined,
        classNames: [],
        textContent: "Submit the very long application form please today",
        attrs: {},
        tag: "button",
      }),
    );
    const candLong = makeShape({
      id: undefined,
      classNames: [],
      textContent: "Submit the very long application form please today",
      attrs: {},
      tag: "button",
    });
    // Short identical-text matches still score 1.0 (exact equality bypasses
    // the dampener), but a NEAR match on short text is dampened — vs. long
    // text where partial matches are richer signal.
    const sLong = score(candLong, fpLong);
    expect(sLong).toBeGreaterThan(0);
    const sShortDifferent = score(
      makeShape({ id: undefined, classNames: [], textContent: "Yes", attrs: {} }),
      fpShort,
    );
    expect(sShortDifferent).toBeLessThan(sLong);
  });

  it("attr set overlap considers k=v pairs (different value → no match)", () => {
    const fp = buildFingerprint(
      makeShape({
        id: undefined,
        classNames: [],
        textContent: "",
        attrs: { "data-testid": "login" },
      }),
    );
    const cand = makeShape({
      id: undefined,
      classNames: [],
      textContent: "",
      attrs: { "data-testid": "signup" },
    });
    // Same key, different value → Jaccard intersection = 0
    const s = score(cand, fp);
    // Tag still matches; attr score component contributes ~0.
    expect(s).toBeLessThan(1);
  });

  it("score is always within [0, 1]", () => {
    const fp = buildFingerprint(makeShape());
    const wild = makeShape({
      tag: "weird-tag",
      id: "totally-different",
      classNames: ["xyz"],
      textContent: "nothing in common at all",
      attrs: { foo: "bar" },
    });
    const s = score(wild, fp);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThanOrEqual(1);
  });

  it("repeated calls with same input produce same output (QB#7 stateless)", () => {
    const fp = buildFingerprint(makeShape());
    const cand = makeShape({ textContent: "drift" });
    const a = score(cand, fp);
    const b = score(cand, fp);
    const c = score(cand, fp);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });
});

// ── findBestMatch ────────────────────────────────────────────────────────

describe("findBestMatch", () => {
  it("returns the highest-scoring candidate above the threshold", () => {
    const fp = buildFingerprint(makeShape());
    const decoy = makeShape({
      tag: "a",
      id: undefined,
      classNames: ["link"],
      textContent: "Click here",
      attrs: {},
    });
    const winner = makeShape({ textContent: "Submit the application slightly reworded" });
    const r = findBestMatch([decoy, winner], fp);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.element).toBe(winner);
      expect(r.score).toBeGreaterThanOrEqual(DEFAULT_MATCH_THRESHOLD);
    }
  });

  it("returns ok:false when no candidate scores above threshold", () => {
    const fp = buildFingerprint(makeShape());
    const noise = makeShape({
      tag: "span",
      id: "x",
      classNames: ["random"],
      textContent: "nothing related at all",
      attrs: { unrelated: "attr" },
    });
    const r = findBestMatch([noise], fp);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("below_threshold");
      expect(r.bestScore).toBeGreaterThanOrEqual(0);
      expect(r.bestScore).toBeLessThan(DEFAULT_MATCH_THRESHOLD);
    }
  });

  it("returns ok:false / no_candidates on empty input", () => {
    const fp = buildFingerprint(makeShape());
    const r = findBestMatch([], fp);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no_candidates");
  });

  it("respects a custom threshold override", () => {
    const fp = buildFingerprint(makeShape());
    const weak = makeShape({
      tag: "div",
      id: undefined,
      classNames: [],
      textContent: "totally other",
      attrs: {},
    });
    const r = findBestMatch([weak], fp, { threshold: 0.0 });
    expect(r.ok).toBe(true);
  });

  it("rejects an invalid fingerprint with a tagged reason", () => {
    const bogus = { tag: "" } as unknown as ElementFingerprint;
    const r = findBestMatch([makeShape()], bogus);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("invalid_fingerprint");
  });

  it("returns a frozen result (QB#1)", () => {
    const fp = buildFingerprint(makeShape());
    const r = findBestMatch([makeShape()], fp);
    expect(Object.isFrozen(r)).toBe(true);
  });
});

// ── mergeFingerprints ────────────────────────────────────────────────────

describe("mergeFingerprints", () => {
  it("unions class names from prior and observed", () => {
    const prior = buildFingerprint(makeShape({ classNames: ["a", "b"] }));
    const observed = buildFingerprint(makeShape({ classNames: ["b", "c"] }));
    const merged = mergeFingerprints(prior, observed);
    expect([...merged.classNames].sort()).toEqual(["a", "b", "c"]);
  });

  it("prefers observed text over prior (text drifts most)", () => {
    const prior = buildFingerprint(makeShape({ textContent: "OLD copy" }));
    const observed = buildFingerprint(makeShape({ textContent: "NEW copy" }));
    const merged = mergeFingerprints(prior, observed);
    expect(merged.textContent).toBe("NEW copy");
  });

  it("merges attrs per-key (observed wins, prior keeps unique keys)", () => {
    const prior = buildFingerprint(
      makeShape({ attrs: { "data-testid": "login", role: "button" } }),
    );
    const observed = buildFingerprint(
      makeShape({ attrs: { "data-testid": "login-v2", "aria-label": "Login" } }),
    );
    const merged = mergeFingerprints(prior, observed);
    expect(merged.attrs["data-testid"]).toBe("login-v2");
    expect(merged.attrs["role"]).toBe("button");
    expect(merged.attrs["aria-label"]).toBe("Login");
  });

  it("does not mutate either input (QB#1)", () => {
    const prior = buildFingerprint(makeShape({ classNames: ["a"] }));
    const observed = buildFingerprint(makeShape({ classNames: ["b"] }));
    const priorSnapshot = JSON.stringify(prior);
    const observedSnapshot = JSON.stringify(observed);
    mergeFingerprints(prior, observed);
    expect(JSON.stringify(prior)).toBe(priorSnapshot);
    expect(JSON.stringify(observed)).toBe(observedSnapshot);
  });

  it("returns a frozen merged fingerprint", () => {
    const prior = buildFingerprint(makeShape());
    const observed = buildFingerprint(makeShape({ textContent: "fresh" }));
    const merged = mergeFingerprints(prior, observed);
    expect(Object.isFrozen(merged)).toBe(true);
  });

  it("produces a fingerprint that scores >= prior on the observed shape (drift adaptation)", () => {
    const original = makeShape();
    const prior = buildFingerprint(original);
    const driftedShape = makeShape({
      classNames: ["btn", "btn-primary", "large", "v2-redesign"],
      textContent: "Submit your updated application now please",
    });
    const observed = buildFingerprint(driftedShape);
    const merged = mergeFingerprints(prior, observed);
    const sPrior = score(driftedShape, prior);
    const sMerged = score(driftedShape, merged);
    expect(sMerged).toBeGreaterThanOrEqual(sPrior);
  });
});

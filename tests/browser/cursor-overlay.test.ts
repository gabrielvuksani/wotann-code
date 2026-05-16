// @vitest-environment happy-dom
/**
 * Tests for src/browser/cursor-overlay.ts.
 *
 * The renderer is the only place in WOTANN that touches a real DOM, so
 * the test suite runs under jsdom (see pragma above). Vitest's default
 * test environment is `node`; the per-file pragma overrides it without
 * affecting any other test file.
 *
 * Coverage matrix (spec-mandated):
 *   1. createCursorOverlay injects a single overlay div into doc.body
 *   2. update() with one frame creates one cursor child
 *   3. update() with two different sessions creates two cursor children
 *   4. update() with a frame for an existing session updates transform
 *      (doesn't duplicate the child)
 *   5. update() with an action label adds a tooltip
 *   6. destroy() removes the overlay div
 *
 * Plus invariants beyond the spec floor:
 *   - update() is idempotent on repeated identical calls
 *   - input frames array is never mutated
 *   - tooltip auto-fades after TOOLTIP_TTL_MS using fake timers
 *   - factory throws when doc.body is null (fail-loud)
 *   - destroy() is idempotent
 *   - destroy() cancels outstanding fade timers
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  createCursorOverlay,
  OVERLAY_ROOT_ID,
  TOOLTIP_TTL_MS,
  __test,
  type RenderCursorFrame,
} from "../../src/browser/cursor-overlay.js";
import type { CursorFrame } from "../../src/computer-use/cursor-sprite.js";

/**
 * Hard-reset the document body between tests without using innerHTML
 * (the project's security hook flags innerHTML assignments). Removing
 * every child individually is functionally equivalent and avoids the
 * XSS-shaped pattern.
 */
function resetBody(): void {
  while (document.body.firstChild) {
    document.body.removeChild(document.body.firstChild);
  }
}

// ── jsdom safety ── verify the environment pragma actually took effect.
// If the suite is accidentally re-run in node env (e.g. someone deletes
// the `@vitest-environment jsdom` pragma) every test would fail with a
// confusing `document is not defined`. We surface that up front.
describe("cursor-overlay :: jsdom environment", () => {
  it("provides a real Document with body", () => {
    expect(typeof document).toBe("object");
    expect(document.body).toBeTruthy();
  });
});

describe("createCursorOverlay :: mount", () => {
  beforeEach(() => {
    resetBody();
  });

  it("injects a single overlay div into doc.body", () => {
    createCursorOverlay(document);
    const overlay = document.getElementById(OVERLAY_ROOT_ID);
    expect(overlay).not.toBeNull();
    expect(overlay?.parentElement).toBe(document.body);
    // Exactly ONE overlay — no duplicates from an accidental re-entry.
    const all = document.querySelectorAll(`#${OVERLAY_ROOT_ID}`);
    expect(all.length).toBe(1);
  });

  it("applies the spec'd fixed-position styles", () => {
    createCursorOverlay(document);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const css = overlay.style.cssText;
    // jsdom normalizes shorthand differently across versions; check the
    // load-bearing declarations one by one rather than asserting the
    // full string equality.
    expect(css).toMatch(/position:\s*fixed/);
    expect(css).toMatch(/inset:\s*0/);
    expect(css).toMatch(/pointer-events:\s*none/);
    expect(css).toMatch(/z-index:\s*2147483647/);
  });

  it("sets aria-hidden so screen readers ignore the swarm", () => {
    createCursorOverlay(document);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
  });

  it("throws when doc.body is null", () => {
    // Construct a fake document whose body is null. Casting through
    // `unknown` keeps TS quiet while letting us hit the QB#6 branch.
    const fake = { body: null, createElement: () => ({}) } as unknown as Document;
    expect(() => createCursorOverlay(fake)).toThrow(/body is null/);
  });
});

describe("update :: cursor lifecycle", () => {
  beforeEach(() => {
    resetBody();
  });

  function frame(sessionId: string, x: number, y: number, extra: Partial<RenderCursorFrame> = {}): CursorFrame {
    // Building via typed literal — the extra fields (actionLabel,
    // sprite) live on `RenderCursorFrame` but the function returns
    // `CursorFrame` to match the spec signature.
    const f: RenderCursorFrame = {
      sessionId,
      x,
      y,
      timestamp: 1700000000000,
      ...extra,
    };
    return f;
  }

  it("creates one cursor child when given one frame", () => {
    const handle = createCursorOverlay(document);
    handle.update([frame("alpha-session", 100, 200)]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    expect(overlay.children.length).toBe(1);
  });

  it("creates two cursor children for two different sessions", () => {
    const handle = createCursorOverlay(document);
    handle.update([
      frame("alpha-session", 100, 200),
      frame("beta-session", 300, 400),
    ]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    expect(overlay.children.length).toBe(2);
  });

  it("does NOT duplicate children when updating an existing session", () => {
    const handle = createCursorOverlay(document);
    handle.update([frame("alpha-session", 100, 200)]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    expect(overlay.children.length).toBe(1);
    const firstChild = overlay.children[0]! as HTMLElement;

    handle.update([frame("alpha-session", 500, 600)]);
    expect(overlay.children.length).toBe(1);
    // Same DOM node — same reference identity. This is the load-bearing
    // assertion that distinguishes "updated" from "replaced".
    expect(overlay.children[0]).toBe(firstChild);
  });

  it("updates the transform on subsequent frames", () => {
    const handle = createCursorOverlay(document);
    handle.update([frame("alpha-session", 100, 200)]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    expect(cursor.style.cssText).toMatch(/translate3d\(100\.00px,\s*200\.00px,\s*0\)/);

    handle.update([frame("alpha-session", 425.5, 87.2)]);
    expect(cursor.style.cssText).toMatch(/translate3d\(425\.50px,\s*87\.20px,\s*0\)/);
  });

  it("renders an id label child with the first 6 chars of the session id", () => {
    const handle = createCursorOverlay(document);
    handle.update([frame("alpha-session-long", 10, 10)]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    // Order of children inside a cursor: dot, idLabel, tooltip.
    expect(cursor.children.length).toBe(3);
    const idLabel = cursor.children[1]! as HTMLElement;
    expect(idLabel.textContent).toBe("alpha-");
  });

  it("uses the sprite color (HSL from buildSprite) for the dot", () => {
    const handle = createCursorOverlay(document);
    const sprite = __test.defaultSprite("alpha-session");
    handle.update([frame("alpha-session", 10, 10)]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const dot = cursor.children[0]! as HTMLElement;
    // The dot's cssText embeds the HSL string; we re-derive it from
    // the same builder the renderer uses.
    expect(dot.style.cssText).toContain(__test.spriteCssColor(sprite));
  });
});

describe("update :: idempotency & immutability", () => {
  beforeEach(() => {
    resetBody();
  });

  it("does not mutate the input frames array", () => {
    const handle = createCursorOverlay(document);
    const frames: readonly CursorFrame[] = Object.freeze([
      Object.freeze({ sessionId: "a", x: 1, y: 2, timestamp: 0 } as CursorFrame),
      Object.freeze({ sessionId: "b", x: 3, y: 4, timestamp: 0 } as CursorFrame),
    ]);
    // Object.freeze + readonly: any mutation would throw under strict
    // mode, so simply calling update() proves we touch nothing.
    expect(() => handle.update(frames)).not.toThrow();
    expect(frames.length).toBe(2);
    expect(frames[0]!.sessionId).toBe("a");
  });

  it("is a visual no-op when called twice with the same frame batch", () => {
    const handle = createCursorOverlay(document);
    const batch: readonly CursorFrame[] = [
      { sessionId: "alpha", x: 50, y: 75, timestamp: 1 },
    ];
    handle.update(batch);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const before = cursor.style.cssText;

    // Second call — same data. cssText must be byte-identical (the
    // renderer's transform-diff cache makes this the no-op path).
    handle.update(batch);
    expect(cursor.style.cssText).toBe(before);
    // Still one cursor child; no duplicates.
    expect(overlay.children.length).toBe(1);
  });
});

describe("update :: action-label tooltip", () => {
  beforeEach(() => {
    resetBody();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function withLabel(sessionId: string, x: number, y: number, actionLabel: string): CursorFrame {
    const f: RenderCursorFrame = { sessionId, x, y, timestamp: 0, actionLabel };
    return f;
  }

  it("shows a tooltip when a frame carries an action label", () => {
    const handle = createCursorOverlay(document);
    handle.update([withLabel("alpha", 100, 200, "click")]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const tooltip = cursor.children[2]! as HTMLElement;
    expect(tooltip.textContent).toBe("click");
    // Visible state: opacity 1, no `visibility: hidden`.
    expect(tooltip.style.cssText).toMatch(/opacity:\s*1/);
    expect(tooltip.style.cssText).not.toMatch(/visibility:\s*hidden/);
  });

  it("hides the tooltip after TOOLTIP_TTL_MS", () => {
    const handle = createCursorOverlay(document);
    handle.update([withLabel("alpha", 100, 200, "click")]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const tooltip = cursor.children[2]! as HTMLElement;
    expect(tooltip.style.cssText).toMatch(/opacity:\s*1/);

    vi.advanceTimersByTime(TOOLTIP_TTL_MS + 1);
    expect(tooltip.style.cssText).toMatch(/opacity:\s*0/);
    expect(tooltip.style.cssText).toMatch(/visibility:\s*hidden/);
  });

  it("rearms the fade timer when a new label arrives before the prior fade", () => {
    const handle = createCursorOverlay(document);
    handle.update([withLabel("alpha", 100, 200, "click")]);
    vi.advanceTimersByTime(TOOLTIP_TTL_MS / 2);
    // Halfway through the click fade, a "type" event arrives.
    handle.update([withLabel("alpha", 100, 200, "type")]);

    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const tooltip = cursor.children[2]! as HTMLElement;
    expect(tooltip.textContent).toBe("type");

    // Advance JUST UNDER the full TTL from the second call. If the
    // timer wasn't re-armed, the original click timer would have
    // fired already (TTL/2 + TTL/2 - 1 = TTL - 1 < TTL would let it
    // through). Tightly bounded: we step TTL - 1 here, then 2 more.
    vi.advanceTimersByTime(TOOLTIP_TTL_MS - 1);
    expect(tooltip.style.cssText).toMatch(/opacity:\s*1/);
    vi.advanceTimersByTime(2);
    expect(tooltip.style.cssText).toMatch(/opacity:\s*0/);
  });

  it("ignores frames whose actionLabel is blank or whitespace", () => {
    const handle = createCursorOverlay(document);
    handle.update([withLabel("alpha", 100, 200, "   ")]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const tooltip = cursor.children[2]! as HTMLElement;
    // Trimmed to empty → tooltip stays hidden.
    expect(tooltip.style.cssText).toMatch(/opacity:\s*0/);
  });
});

describe("update :: sprite hint priority", () => {
  beforeEach(() => {
    resetBody();
  });

  it("uses a producer-supplied sprite on FIRST sight", () => {
    const handle = createCursorOverlay(document);
    const customSprite = {
      sessionId: "alpha",
      hue: 7,
      saturation: 100,
      lightness: 42,
      sizePx: 24,
    };
    const f: RenderCursorFrame = {
      sessionId: "alpha",
      x: 0,
      y: 0,
      timestamp: 0,
      sprite: customSprite,
    };
    handle.update([f]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const dot = cursor.children[0]! as HTMLElement;
    expect(dot.style.cssText).toContain(__test.spriteCssColor(customSprite));
  });

  it("does not mutate visual identity if a later frame supplies a different sprite", () => {
    const handle = createCursorOverlay(document);
    const first = {
      sessionId: "alpha",
      hue: 10,
      saturation: 90,
      lightness: 50,
      sizePx: 24,
    };
    const second = {
      sessionId: "alpha",
      hue: 200,
      saturation: 50,
      lightness: 30,
      sizePx: 24,
    };
    handle.update([
      { sessionId: "alpha", x: 0, y: 0, timestamp: 0, sprite: first } as RenderCursorFrame,
    ]);
    const overlay = document.getElementById(OVERLAY_ROOT_ID) as HTMLElement;
    const cursor = overlay.children[0]! as HTMLElement;
    const dot = cursor.children[0]! as HTMLElement;
    const styleBefore = dot.style.cssText;

    handle.update([
      { sessionId: "alpha", x: 50, y: 50, timestamp: 1, sprite: second } as RenderCursorFrame,
    ]);
    // Dot's color portion is unchanged — only the parent's transform
    // updates. Verifying the full dot cssText is byte-identical proves
    // the renderer treated `second` as a no-op for visual identity.
    expect(dot.style.cssText).toBe(styleBefore);
  });
});

describe("destroy :: teardown", () => {
  beforeEach(() => {
    resetBody();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("removes the overlay div from the document", () => {
    const handle = createCursorOverlay(document);
    handle.update([{ sessionId: "alpha", x: 1, y: 1, timestamp: 0 }]);
    expect(document.getElementById(OVERLAY_ROOT_ID)).not.toBeNull();

    handle.destroy();
    expect(document.getElementById(OVERLAY_ROOT_ID)).toBeNull();
  });

  it("is safe to call twice (idempotent)", () => {
    const handle = createCursorOverlay(document);
    handle.destroy();
    expect(() => handle.destroy()).not.toThrow();
    expect(document.getElementById(OVERLAY_ROOT_ID)).toBeNull();
  });

  it("cancels outstanding fade timers", () => {
    const handle = createCursorOverlay(document);
    handle.update([
      { sessionId: "alpha", x: 0, y: 0, timestamp: 0, actionLabel: "click" } as RenderCursorFrame,
    ]);
    handle.destroy();
    // If the timer were still pending we'd see a tooltip-restyle
    // attempt after teardown. Advancing past TTL must be a no-op.
    expect(() => vi.advanceTimersByTime(TOOLTIP_TTL_MS + 100)).not.toThrow();
    expect(document.getElementById(OVERLAY_ROOT_ID)).toBeNull();
  });

  it("turns update() into a no-op after destruction", () => {
    const handle = createCursorOverlay(document);
    handle.destroy();
    expect(() =>
      handle.update([{ sessionId: "alpha", x: 1, y: 1, timestamp: 0 }]),
    ).not.toThrow();
    // No overlay was re-created.
    expect(document.getElementById(OVERLAY_ROOT_ID)).toBeNull();
  });
});

describe("helpers :: pure surface", () => {
  it("shortId returns the first 6 chars of a long id", () => {
    expect(__test.shortId("alpha-session-long")).toBe("alpha-");
  });

  it("shortId returns the entire id when shorter than 6 chars", () => {
    expect(__test.shortId("a")).toBe("a");
  });

  it("readActionLabel trims whitespace and rejects non-strings", () => {
    expect(__test.readActionLabel({ sessionId: "x", x: 0, y: 0, timestamp: 0 } as CursorFrame)).toBe(
      "",
    );
    const f: RenderCursorFrame = {
      sessionId: "x",
      x: 0,
      y: 0,
      timestamp: 0,
      actionLabel: "  click  ",
    };
    expect(__test.readActionLabel(f)).toBe("click");
  });

  it("readSpriteHint accepts a well-formed sprite-shaped object", () => {
    const f: RenderCursorFrame = {
      sessionId: "x",
      x: 0,
      y: 0,
      timestamp: 0,
      sprite: { sessionId: "x", hue: 0, saturation: 50, lightness: 50, sizePx: 24 },
    };
    expect(__test.readSpriteHint(f)).not.toBeNull();
  });

  it("readSpriteHint rejects a malformed sprite-shaped object", () => {
    const f = {
      sessionId: "x",
      x: 0,
      y: 0,
      timestamp: 0,
      // Missing hue type — won't pass the typeof check.
      sprite: { sessionId: "x", hue: "red", saturation: 50, lightness: 50, sizePx: 24 },
    } as unknown as CursorFrame;
    expect(__test.readSpriteHint(f)).toBeNull();
  });
});

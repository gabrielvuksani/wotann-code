/**
 * Browser-side virtual cursor renderer — V9 T11.1 finishing wire.
 *
 * Bridges the parallel virtual-cursor pool (which emits per-tick
 * `CursorFrame[]` arrays) to a live `Document`. Each `update()` call
 * paints / repositions one DOM node per session id; `destroy()` tears
 * it all down. The module is the SOLE place in the WOTANN tree that
 * speaks real DOM — every upstream layer (pool, consumer, sprite math)
 * is intentionally DOM-free so it stays unit-testable in Node.
 *
 * Architecture
 * ────────────
 *   pool.tick()  →  CursorFrame[]                       (pure data)
 *                       │
 *                       ▼
 *               overlay.update(frames)                  (this file)
 *                       │
 *                       ▼
 *             #wotann-cursor-overlay > [cursor div]+    (real DOM)
 *
 * The overlay is a single fixed-position `<div>` at the document body
 * with `pointer-events: none`, so it never intercepts real user input.
 * Cursor nodes are children, positioned via `transform: translate3d`
 * for GPU-accelerated layer promotion (avoids per-frame layout).
 *
 * Quality bars
 *   - QB#1 immutability — input `frames` array is never mutated; we
 *     copy each frame's relevant fields into per-session state.
 *   - QB#3 honest results — `update()` is idempotent; calling it with
 *     the same frame batch twice produces zero DOM mutations the
 *     second time (style strings cached + diffed before assignment).
 *   - QB#6 fail loud — `createCursorOverlay(doc)` throws on a doc
 *     that has no `body` (e.g. detached document, mid-parse SSR).
 *   - QB#7 per-call state — the factory returns a fresh closure per
 *     call. No module-level mutable state; two overlays on the same
 *     document coexist with separate root nodes.
 *   - QB#11 sibling-site scan — nothing else in src/browser/ injects
 *     a fixed-position overlay; this is the SOLE rendering surface for
 *     the virtual-cursor pool.
 *
 * jsdom note: tests run under `// @vitest-environment jsdom`. jsdom
 * implements all DOM APIs this file uses (createElement, appendChild,
 * style assignment, dataset, textContent). No `requestAnimationFrame`
 * — the spec asks for synchronous work + plain `setTimeout` for the
 * 800 ms tooltip fade so jsdom can advance it via `vi.useFakeTimers`.
 */

import { spriteToRgb, buildSprite } from "../computer-use/cursor-sprite.js";
import type { CursorFrame, CursorSprite } from "../computer-use/cursor-sprite.js";

// ── Minimal structural DOM interfaces ──────────────────────
//
// Keeping these local avoids bringing `lib.dom` into the project's
// tsconfig (which would expose every other source file to a 25k-line
// type surface they neither need nor want). Each interface declares
// ONLY the slice of behavior this module touches.

interface OverlayCSSStyleDeclaration {
  cssText: string;
}

interface OverlayElement {
  readonly style: OverlayCSSStyleDeclaration;
  id: string;
  textContent: string | null;
  appendChild(child: OverlayElement): OverlayElement;
  removeChild(child: OverlayElement): OverlayElement;
  remove(): void;
  setAttribute(name: string, value: string): void;
}

interface OverlayDocument {
  body: OverlayElement | null;
  createElement(tagName: string): OverlayElement;
}

// ── Public surface ─────────────────────────────────────────

/**
 * Optional renderer-aware extension to `CursorFrame`. The pool's own
 * `CursorFrame` (cursor-sprite.ts) has no concept of "the cursor just
 * did something" — that's a rendering concern. Producers that want a
 * floating tooltip pass enriched frames whose extra fields the
 * overlay reads defensively (runtime `typeof` check, not type cast).
 *
 * Kept as a typed export so callers can opt in; the public `update()`
 * signature still takes the canonical `readonly CursorFrame[]` so
 * legacy producers (e.g. `virtual-cursor-consumer.ts`) work unchanged.
 */
export interface RenderCursorFrame extends CursorFrame {
  /**
   * Short human-readable action label ("click", "type", "scroll").
   * Rendered as a tooltip ABOVE the cursor. Auto-fades after the
   * tooltip TTL (default 800 ms). Empty / missing → no tooltip.
   */
  readonly actionLabel?: string;
  /**
   * Optional explicit sprite — if absent the overlay builds one on
   * first sight using a neutral mid-gray background. Once a sprite is
   * resolved for a session id, it's cached: subsequent frames don't
   * need to re-supply it.
   */
  readonly sprite?: CursorSprite;
}

export interface CursorOverlayHandle {
  update(frames: readonly CursorFrame[]): void;
  destroy(): void;
}

/**
 * Stable element id of the overlay root. Exported as a const so tests
 * can `doc.getElementById(OVERLAY_ROOT_ID)` without re-deriving the
 * string. Exporting the literal also lets a caller inspect "is the
 * overlay already mounted in this document?" without keeping the
 * handle reference around.
 */
export const OVERLAY_ROOT_ID = "wotann-cursor-overlay";

/**
 * Tooltip lifetime in ms. Spec calls for 800 ms display + fade. Kept
 * exported so adjacent components (and tests) can match the cadence.
 */
export const TOOLTIP_TTL_MS = 800;

const CURSOR_SIZE_PX = 20;
const LABEL_MAX_CHARS = 6;

// ── Internal per-cursor cache ──────────────────────────────
//
// Caching the last-applied `transform`, `actionLabel`, and sprite
// makes `update()` idempotent: repeated calls with the same frame
// don't re-write the same style string (jsdom recalc + every real
// browser style invalidation are O(child-rule-count), so skipping is
// a measurable perf + correctness win).

interface CursorNodeState {
  readonly root: OverlayElement;
  readonly dot: OverlayElement;
  readonly idLabel: OverlayElement;
  readonly tooltip: OverlayElement;
  lastTransform: string;
  lastActionLabel: string;
  /**
   * Timer handle for the auto-fade. Stored so a NEW action label
   * (received before the previous fade fired) cancels the prior
   * timer and re-arms — preserves the "tooltip lives for 800 ms after
   * the LATEST action" semantic without leaking timers.
   */
  fadeTimer: ReturnType<typeof setTimeout> | null;
  sprite: CursorSprite;
}

// ── Helpers ────────────────────────────────────────────────

/**
 * Pure helper: derive a deterministic, vivid sprite for a session id
 * if the producer didn't supply one. Mid-gray (#808080) as the
 * "background" matches the pool's own default in `spawn()` so a
 * cursor that travels through both surfaces keeps a consistent hue.
 */
function defaultSprite(sessionId: string): CursorSprite {
  return buildSprite(sessionId, [128, 128, 128]);
}

/**
 * Render an HSL color string from a sprite. Inlined as a 3-line
 * helper rather than imported because `cursor-sprite.ts` doesn't
 * expose it (HSL→CSS is a presentation concern, not a math one).
 */
function spriteCssColor(sprite: CursorSprite): string {
  // Legacy comma-separated HSL syntax (CSS Color 3). Modern browsers
  // accept both forms, but the space-separated CSS Color 4 syntax gets
  // silently dropped by happy-dom's CSS parser and by older Safari
  // builds — staying on the comma form keeps the test surface and a
  // broader browser matrix happy.
  return `hsl(${sprite.hue.toFixed(3)}, ${sprite.saturation.toFixed(3)}%, ${sprite.lightness.toFixed(3)}%)`;
}

/**
 * Build the cursor-dot style string. Pulled into a helper so update()
 * can compare cached vs. computed in one place — change the formula
 * here and idempotency stays correct.
 */
function buildDotStyle(sprite: CursorSprite): string {
  const color = spriteCssColor(sprite);
  return [
    `position: absolute`,
    `top: 0`,
    `left: 0`,
    `width: ${CURSOR_SIZE_PX}px`,
    `height: ${CURSOR_SIZE_PX}px`,
    `border-radius: 50%`,
    `background: ${color}`,
    `border: 2px solid rgba(0,0,0,0.35)`,
    `box-shadow: 0 1px 3px rgba(0,0,0,0.45)`,
    // Visual cursor center should match (x, y), not its top-left.
    // We translate the whole cursor-root by (x, y) then offset the
    // dot child by half its size with margin-left/top.
    `margin-left: ${-CURSOR_SIZE_PX / 2}px`,
    `margin-top: ${-CURSOR_SIZE_PX / 2}px`,
  ].join("; ");
}

/**
 * Build the id-label style string. The label sits ABOVE the cursor,
 * showing the first 6 chars of the session id so the user can match
 * an on-screen cursor to its log line.
 *
 * Color is the sprite's hue at low lightness for legibility against
 * arbitrary backgrounds. Pure-white text on a coloured background
 * "blooms" on dark wallpapers; we instead darken the sprite color
 * and let CSS shadow handle separation.
 */
function buildIdLabelStyle(sprite: CursorSprite): string {
  const color = spriteCssColor(sprite);
  // Slightly transparent black backdrop so the label reads on every wallpaper.
  return [
    `position: absolute`,
    `bottom: ${CURSOR_SIZE_PX / 2 + 6}px`,
    `left: 0`,
    `transform: translateX(-50%)`,
    `padding: 2px 6px`,
    `font: 600 10px/1.2 -apple-system, system-ui, sans-serif`,
    `color: ${color}`,
    `background: rgba(0,0,0,0.65)`,
    `border-radius: 4px`,
    `white-space: nowrap`,
    `pointer-events: none`,
    `user-select: none`,
  ].join("; ");
}

/**
 * Build the tooltip style — VISIBLE state. The "hidden" state is
 * separately produced inline (display: none) by the fade-out timer.
 */
function buildTooltipStyle(visible: boolean): string {
  const base = [
    `position: absolute`,
    `bottom: ${CURSOR_SIZE_PX / 2 + 24}px`,
    `left: 0`,
    `transform: translateX(-50%)`,
    `padding: 3px 8px`,
    `font: 500 11px/1.2 -apple-system, system-ui, sans-serif`,
    `color: rgba(255,255,255,0.95)`,
    `background: rgba(20,20,24,0.92)`,
    `border-radius: 6px`,
    `white-space: nowrap`,
    `pointer-events: none`,
    `user-select: none`,
    `transition: opacity 200ms ease-out`,
  ];
  base.push(visible ? `opacity: 1` : `opacity: 0`);
  if (!visible) base.push(`visibility: hidden`);
  return base.join("; ");
}

/**
 * Extract a sprite from a frame if the producer attached one. Done
 * with a defensive `typeof` instead of a cast so a malformed third
 * party frame can't crash the renderer.
 */
function readSpriteHint(frame: CursorFrame): CursorSprite | null {
  const maybe = (frame as RenderCursorFrame).sprite;
  if (!maybe) return null;
  // Minimal shape check — we accept any object that looks sprite-ish.
  if (
    typeof maybe.sessionId === "string" &&
    typeof maybe.hue === "number" &&
    typeof maybe.saturation === "number" &&
    typeof maybe.lightness === "number" &&
    typeof maybe.sizePx === "number"
  ) {
    return maybe;
  }
  return null;
}

/**
 * Extract an action label from a frame. Returns the empty string when
 * absent / blank so call-sites can compare without `null` juggling.
 */
function readActionLabel(frame: CursorFrame): string {
  const maybe = (frame as RenderCursorFrame).actionLabel;
  if (typeof maybe !== "string") return "";
  return maybe.trim();
}

/**
 * First N chars of a session id, used as the visible id label.
 */
function shortId(sessionId: string): string {
  return sessionId.slice(0, LABEL_MAX_CHARS);
}

// ── Factory ────────────────────────────────────────────────

export function createCursorOverlay(doc: Document): CursorOverlayHandle {
  // The factory accepts a real `Document`. Internally we use the
  // narrower `OverlayDocument` interface so the rest of the module
  // doesn't depend on lib.dom — TypeScript's structural typing means
  // `Document` is assignable as long as the methods we use match.
  const ndoc = doc as unknown as OverlayDocument;
  if (!ndoc.body) {
    // Fail loud (QB #6) — an SSR pre-DOM environment or a detached
    // document is a programmer error here. Better to surface than to
    // silently no-op and confuse downstream debug.
    throw new Error("createCursorOverlay: doc.body is null; cannot mount overlay");
  }

  const root = ndoc.createElement("div");
  root.id = OVERLAY_ROOT_ID;
  root.style.cssText = [
    `position: fixed`,
    `inset: 0`,
    `pointer-events: none`,
    `z-index: 2147483647`,
    // Disable selection / drag on every descendant so the overlay
    // never visually flickers when a user lasso-selects underneath.
    `user-select: none`,
  ].join("; ");
  // `aria-hidden` so screen readers ignore the cursor swarm. Real
  // a11y for multi-cursor mode is a separate concern (audible cues +
  // alternative timeline UI) tracked elsewhere.
  root.setAttribute("aria-hidden", "true");
  ndoc.body.appendChild(root);

  const nodes = new Map<string, CursorNodeState>();
  let destroyed = false;

  /**
   * Build a fresh cursor node tree for a session. The root is a
   * relatively-positioned 0-size div whose `transform` carries the
   * (x, y) position — children offset themselves from this anchor.
   */
  function buildCursorNode(sprite: CursorSprite): CursorNodeState {
    const cursorRoot = ndoc.createElement("div");
    cursorRoot.style.cssText = [
      `position: absolute`,
      `top: 0`,
      `left: 0`,
      `width: 0`,
      `height: 0`,
      // No transform yet; update() writes it on first frame so the
      // diff check never collapses an initial render into a no-op.
      `will-change: transform`,
    ].join("; ");

    const dot = ndoc.createElement("div");
    dot.style.cssText = buildDotStyle(sprite);

    const idLabel = ndoc.createElement("div");
    idLabel.style.cssText = buildIdLabelStyle(sprite);

    const tooltip = ndoc.createElement("div");
    tooltip.style.cssText = buildTooltipStyle(false);

    cursorRoot.appendChild(dot);
    cursorRoot.appendChild(idLabel);
    cursorRoot.appendChild(tooltip);

    return {
      root: cursorRoot,
      dot,
      idLabel,
      tooltip,
      lastTransform: "",
      lastActionLabel: "",
      fadeTimer: null,
      sprite,
    };
  }

  function update(frames: readonly CursorFrame[]): void {
    if (destroyed) {
      // Honest no-op (QB#6 honest stub): we don't throw, because the
      // pool consumer might call update() once more after destroy()
      // in a teardown race. Throwing would crash the host; logging
      // would spam. Silent no-op + the public state already reflects
      // "destroyed" is the most-honest middle ground here.
      return;
    }

    // Per QB#1 immutability we treat `frames` as read-only. We DON'T
    // sort or filter the array in place; we iterate it and consult
    // our own state map for diffing.
    for (const frame of frames) {
      if (!frame || typeof frame.sessionId !== "string") continue;

      // Resolve sprite for this session. Order of precedence:
      //   1. Producer-supplied (frame.sprite) on FIRST sight only —
      //      we don't let later frames mutate the visual identity of
      //      an already-rendered cursor.
      //   2. Cached from a prior frame.
      //   3. Deterministic default from session id.
      let state = nodes.get(frame.sessionId);
      if (!state) {
        const hint = readSpriteHint(frame);
        const sprite = hint ?? defaultSprite(frame.sessionId);
        state = buildCursorNode(sprite);
        nodes.set(frame.sessionId, state);
        // ID label content is stable for the lifetime of the cursor.
        state.idLabel.textContent = shortId(frame.sessionId);
        root.appendChild(state.root);
      }

      // Compose the position transform. We round to 2 decimal places
      // so two frames at "the same" position produce identical style
      // strings even when one has a tiny floating-point delta — keeps
      // the idempotency check correct in the face of sub-pixel jitter.
      const tx = Number.isFinite(frame.x) ? frame.x : 0;
      const ty = Number.isFinite(frame.y) ? frame.y : 0;
      const nextTransform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;

      if (state.lastTransform !== nextTransform) {
        // We rewrite the cssText to preserve `will-change` + the
        // dimensional base. Setting `style.transform` directly would
        // also work but jsdom doesn't always reflect setProperty
        // through `cssText`, so we use the same channel for read +
        // write to keep both worlds consistent.
        state.root.style.cssText = [
          `position: absolute`,
          `top: 0`,
          `left: 0`,
          `width: 0`,
          `height: 0`,
          `will-change: transform`,
          `transform: ${nextTransform}`,
        ].join("; ");
        state.lastTransform = nextTransform;
      }

      // Tooltip / action-label handling.
      const label = readActionLabel(frame);
      if (label !== state.lastActionLabel) {
        // Clear any prior fade — the LATEST label resets the timer.
        if (state.fadeTimer !== null) {
          clearTimeout(state.fadeTimer);
          state.fadeTimer = null;
        }
        if (label === "") {
          // Producer cleared the label: hide tooltip immediately.
          state.tooltip.textContent = "";
          state.tooltip.style.cssText = buildTooltipStyle(false);
        } else {
          state.tooltip.textContent = label;
          state.tooltip.style.cssText = buildTooltipStyle(true);
          // Schedule auto-fade. We capture `state` by closure (not by
          // session id) so a despawn-then-respawn doesn't accidentally
          // fade the NEW cursor's tooltip.
          const localState = state;
          localState.fadeTimer = setTimeout(() => {
            // Defensive: by the time the timer fires the overlay may
            // be destroyed. Read the closure-captured state directly;
            // no map lookup needed.
            localState.tooltip.style.cssText = buildTooltipStyle(false);
            localState.lastActionLabel = "";
            localState.fadeTimer = null;
          }, TOOLTIP_TTL_MS);
        }
        state.lastActionLabel = label;
      }
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    // Cancel every outstanding fade timer FIRST — otherwise they fire
    // after teardown and touch detached nodes (jsdom tolerates this
    // but real browsers log noisy warnings).
    for (const state of nodes.values()) {
      if (state.fadeTimer !== null) {
        clearTimeout(state.fadeTimer);
        state.fadeTimer = null;
      }
    }
    nodes.clear();
    // `remove()` detaches from the parent if attached; safe to call
    // even after a manual detach (idempotent in the DOM spec).
    root.remove();
  }

  return { update, destroy };
}

// ── Test-only utilities ────────────────────────────────────
//
// Re-exported helpers so the test file can validate computed styles
// without re-implementing the formula. NOT part of the production
// `CursorOverlayHandle` surface — consumers should call update() and
// inspect the resulting DOM rather than peek into our style builders.

export const __test = {
  buildDotStyle,
  buildIdLabelStyle,
  buildTooltipStyle,
  spriteCssColor,
  defaultSprite,
  shortId,
  readActionLabel,
  readSpriteHint,
  // re-exported for convenience in tests that want to assert that
  // the rendered color matches the sprite math
  spriteToRgb,
};

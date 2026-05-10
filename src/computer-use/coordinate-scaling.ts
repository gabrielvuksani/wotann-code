/**
 * coordinate-scaling — Remap layer for downscaled-screenshot ↔ real-screen
 * coordinates. The Anthropic Computer Use docs (May 2026) explicitly warn:
 *
 *   "If you send a screenshot at one resolution but ask for a click at
 *    coordinates from the original resolution, the click will land in the
 *    wrong place. Always remap coordinates before issuing actions."
 *
 * Source: platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
 *
 * Why this matters in WOTANN: every provider's vision model has different
 * preferred resolutions (Claude prefers ≤1280×800, GPT prefers ≤2048 long
 * edge, Gemini accepts native). Even within one provider, retina screens
 * are 2x DPI — the screenshot is 2880×1800 but the model "sees" 1280×800.
 * If the model emits {x: 640, y: 400} and the runtime forwards that to the
 * platform-bindings click(), the click lands at the actual pixel (640,400)
 * — which is the upper-left quadrant of what the model thought was the
 * center.
 *
 * This module is pure functions only — no I/O, no global state. The
 * perception-adapter calls `applyDownscale` before sending to the model;
 * the action executor calls `remapToScreen` before forwarding to the
 * platform driver.
 *
 * Quality bars (sibling modules):
 *   - QB#1 immutable: every input is read-only, every output is fresh
 *   - QB#7 stateless: no module-level mutation, all functions pure
 *   - QB#3 honest: division-by-zero / inverted regions return error,
 *                  never silently produce NaN coordinates
 */

// ── Types ─────────────────────────────────────────────────────────────

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Region {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ScaleContext {
  /** True screen pixel dimensions (e.g. 2880×1800 on a retina display). */
  readonly screenWidth: number;
  readonly screenHeight: number;
  /** What the model sees after downscaling (e.g. 1280×800). */
  readonly viewWidth: number;
  readonly viewHeight: number;
}

export type ScaleResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// ── Validation helpers ────────────────────────────────────────────────

function isFinitePositive(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

function validateContext(ctx: ScaleContext): { ok: true } | { ok: false; error: string } {
  if (
    !isFinitePositive(ctx.screenWidth) ||
    !isFinitePositive(ctx.screenHeight) ||
    !isFinitePositive(ctx.viewWidth) ||
    !isFinitePositive(ctx.viewHeight)
  ) {
    return { ok: false, error: "ScaleContext requires finite positive dimensions" };
  }
  return { ok: true };
}

// ── Public API ────────────────────────────────────────────────────────

/**
 * Anthropic's recommended downscale target so the model sees a
 * predictable resolution regardless of host hardware. Returns the
 * largest size where neither dimension exceeds the configured maxes
 * AND the aspect ratio matches the screen exactly. Default targets
 * Claude's documented ≤1280×800 sweet spot.
 */
export function recommendedViewSize(
  screenWidth: number,
  screenHeight: number,
  opts: { readonly maxWidth?: number; readonly maxHeight?: number } = {},
): { readonly viewWidth: number; readonly viewHeight: number } {
  const maxW = opts.maxWidth ?? 1280;
  const maxH = opts.maxHeight ?? 800;
  if (!isFinitePositive(screenWidth) || !isFinitePositive(screenHeight)) {
    return { viewWidth: maxW, viewHeight: maxH };
  }
  const aspect = screenWidth / screenHeight;
  // Try fitting by width first; if height overruns, fit by height.
  let viewWidth = Math.min(screenWidth, maxW);
  let viewHeight = Math.round(viewWidth / aspect);
  if (viewHeight > maxH) {
    viewHeight = maxH;
    viewWidth = Math.round(viewHeight * aspect);
  }
  // Round to even integers — odd-pixel screenshots break some bundlers.
  viewWidth = Math.max(1, viewWidth - (viewWidth % 2));
  viewHeight = Math.max(1, viewHeight - (viewHeight % 2));
  return { viewWidth, viewHeight };
}

/**
 * Remap a coordinate the model emitted in view-space to a coordinate
 * in screen-space, ready for platform-bindings.click() / move() / etc.
 *
 * Inverse of `applyDownscale`. Both are linear in each axis.
 */
export function remapToScreen(p: Point, ctx: ScaleContext): ScaleResult<Point> {
  const v = validateContext(ctx);
  if (!v.ok) return v;
  if (
    typeof p.x !== "number" ||
    typeof p.y !== "number" ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y)
  ) {
    return { ok: false, error: "Point requires finite numeric x,y" };
  }
  const sx = ctx.screenWidth / ctx.viewWidth;
  const sy = ctx.screenHeight / ctx.viewHeight;
  return {
    ok: true,
    value: {
      x: Math.round(p.x * sx),
      y: Math.round(p.y * sy),
    },
  };
}

/**
 * Reverse direction: take a real-screen coordinate (e.g. cursor pos
 * read from the OS) and downscale it to view-space so the model can
 * reason about it on the same coordinate grid as the screenshot.
 */
export function applyDownscale(p: Point, ctx: ScaleContext): ScaleResult<Point> {
  const v = validateContext(ctx);
  if (!v.ok) return v;
  if (
    typeof p.x !== "number" ||
    typeof p.y !== "number" ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y)
  ) {
    return { ok: false, error: "Point requires finite numeric x,y" };
  }
  const sx = ctx.viewWidth / ctx.screenWidth;
  const sy = ctx.viewHeight / ctx.screenHeight;
  return {
    ok: true,
    value: {
      x: Math.round(p.x * sx),
      y: Math.round(p.y * sy),
    },
  };
}

/**
 * Remap a region (used by zoom action and take_screenshot region).
 * Returns the same shape as input, with each corner remapped.
 */
export function remapRegionToScreen(r: Region, ctx: ScaleContext): ScaleResult<Region> {
  const v = validateContext(ctx);
  if (!v.ok) return v;
  if (
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !isFinitePositive(r.w) ||
    !isFinitePositive(r.h)
  ) {
    return { ok: false, error: "Region requires finite x,y and positive w,h" };
  }
  const sx = ctx.screenWidth / ctx.viewWidth;
  const sy = ctx.screenHeight / ctx.viewHeight;
  return {
    ok: true,
    value: {
      x: Math.round(r.x * sx),
      y: Math.round(r.y * sy),
      w: Math.round(r.w * sx),
      h: Math.round(r.h * sy),
    },
  };
}

/**
 * Whether the context represents a 1:1 pass-through (model sees the
 * actual screen). Useful for skipping remap work on simple monitors.
 */
export function isPassThrough(ctx: ScaleContext): boolean {
  const v = validateContext(ctx);
  if (!v.ok) return false;
  return ctx.screenWidth === ctx.viewWidth && ctx.screenHeight === ctx.viewHeight;
}

/**
 * Build a ScaleContext from a screenshot Buffer's actual pixel dims +
 * the host screen dims. Throws nothing — returns ok:false if either
 * pair is invalid.
 */
export function buildContext(args: {
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
}): ScaleResult<ScaleContext> {
  const ctx: ScaleContext = Object.freeze({
    screenWidth: args.screenWidth,
    screenHeight: args.screenHeight,
    viewWidth: args.viewWidth,
    viewHeight: args.viewHeight,
  });
  const v = validateContext(ctx);
  if (!v.ok) return v;
  return { ok: true, value: ctx };
}

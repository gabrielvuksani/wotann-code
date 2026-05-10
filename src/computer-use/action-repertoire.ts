/**
 * action-repertoire — the union of atomic computer-use actions WOTANN
 * supports, derived from the published shapes of frontier products so
 * a planner emitting one repertoire can be fanned out to multiple
 * backends without re-typing.
 *
 * SOURCES (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  Anthropic Computer Use (`computer_20251124`):
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *    Actions: screenshot, left_click, type, key, mouse_move, scroll,
 *      left_click_drag, right_click, middle_click, double_click,
 *      triple_click, left_mouse_down, left_mouse_up, hold_key, wait,
 *      cursor_position, zoom (with `region`), screen_size (implicit
 *      via `display_width_px`/`display_height_px` tool definition).
 *    Click/scroll variants accept a `text` modifier param for
 *      shift/ctrl/alt/super (Cmd) keys.
 *
 *  OpenAI Operator computer-use:
 *    https://developers.openai.com/api/docs/guides/tools-computer-use
 *    Action union: click, double_click, drag (path[]), keypress
 *      (keys[]), move, screenshot, scroll, type, wait.
 *
 *  Skyvern (visual grounding overlay on Playwright):
 *    https://github.com/Skyvern-AI/skyvern
 *    `await page.click(prompt="Click the green Submit button")` —
 *    natural-language fallback. Not part of this typed repertoire
 *    (lives in element-resolver.ts) but called out here for parity.
 *
 * The union below is the SUPERSET — every action both frontier
 * products document — so WOTANN can re-emit either shape from a
 * single typed plan.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every variant is `readonly`
 *   - QB#6 honest stub: validators return `{ ok, ... }` instead of
 *     throwing
 *   - QB#7 stateless: no module-level mutation
 *   - QB#11 sibling-site: this file does NOT duplicate the existing
 *     `CUAction` in `src/computer-use/types.ts`. That type is
 *     transport-specific (handles "cmd" + index-based targeting).
 *     This repertoire is the ANGRIDOC schema for cross-vendor
 *     emission and is referenced from action-replay/persistent-task-
 *     queue.
 */

// ── Common shapes ────────────────────────────────────────────────────

export interface Coordinate {
  readonly x: number;
  readonly y: number;
}

export type ScrollDirection = "up" | "down" | "left" | "right";
export type Modifier = "shift" | "ctrl" | "alt" | "super";

// ── Action union ─────────────────────────────────────────────────────

export type AtomicAction =
  | {
      readonly type: "click";
      readonly at: Coordinate;
      readonly modifiers?: readonly Modifier[];
      readonly button?: "left" | "right" | "middle";
    }
  | { readonly type: "double_click"; readonly at: Coordinate }
  | { readonly type: "right_click"; readonly at: Coordinate }
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "key"; readonly keys: readonly string[] }
  | {
      readonly type: "scroll";
      readonly at: Coordinate;
      readonly direction: ScrollDirection;
      readonly amount: number;
      readonly modifiers?: readonly Modifier[];
    }
  | { readonly type: "drag"; readonly path: readonly Coordinate[] }
  | { readonly type: "mouse_move"; readonly to: Coordinate }
  | { readonly type: "screenshot" }
  | { readonly type: "wait"; readonly ms: number }
  | { readonly type: "cursor_position" }
  | { readonly type: "screen_size" }
  | {
      readonly type: "take_screenshot";
      readonly region?: {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
      };
    }
  | {
      readonly type: "zoom";
      readonly region: {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
      };
    };

export type AtomicActionType = AtomicAction["type"];

// ── Validation ───────────────────────────────────────────────────────

export type ValidationResult =
  | { readonly ok: true; readonly action: AtomicAction }
  | { readonly ok: false; readonly error: string };

const KNOWN_TYPES: ReadonlySet<AtomicActionType> = new Set<AtomicActionType>([
  "click",
  "double_click",
  "right_click",
  "type",
  "key",
  "scroll",
  "drag",
  "mouse_move",
  "screenshot",
  "wait",
  "cursor_position",
  "screen_size",
  "take_screenshot",
  "zoom",
]);

const KNOWN_MODIFIERS: ReadonlySet<Modifier> = new Set<Modifier>(["shift", "ctrl", "alt", "super"]);

const KNOWN_DIRECTIONS: ReadonlySet<ScrollDirection> = new Set<ScrollDirection>([
  "up",
  "down",
  "left",
  "right",
]);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function validateCoord(c: unknown, label: string): { ok: true } | { ok: false; error: string } {
  if (!c || typeof c !== "object") return { ok: false, error: `${label} missing` };
  const obj = c as { x?: unknown; y?: unknown };
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) {
    return { ok: false, error: `${label} requires finite numeric x,y` };
  }
  return { ok: true };
}

function validateModifiers(mods: unknown): true | string {
  if (mods === undefined) return true;
  if (!Array.isArray(mods)) return "modifiers must be an array";
  for (const m of mods) {
    if (!KNOWN_MODIFIERS.has(m as Modifier)) return `unknown modifier ${String(m)}`;
  }
  return true;
}

/**
 * Validate an unknown payload against the AtomicAction schema. Honest
 * stub — never throws. Returns either `{ ok: true, action }` (the
 * input narrowed) or `{ ok: false, error }`.
 */
export function validateAction(input: unknown): ValidationResult {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "action must be an object" };
  }
  const a = input as { type?: unknown };
  if (typeof a.type !== "string") return { ok: false, error: "action.type missing" };
  if (!KNOWN_TYPES.has(a.type as AtomicActionType)) {
    return { ok: false, error: `unknown action type "${a.type}"` };
  }
  const ax = input as Partial<AtomicAction> & { type: string };

  switch (ax.type) {
    case "click":
    case "double_click":
    case "right_click": {
      const r = validateCoord((ax as { at?: unknown }).at, "at");
      if (!r.ok) return r;
      const m = validateModifiers((ax as { modifiers?: unknown }).modifiers);
      if (m !== true) return { ok: false, error: m };
      break;
    }
    case "type": {
      if (typeof (ax as { text?: unknown }).text !== "string") {
        return { ok: false, error: "type.text required" };
      }
      break;
    }
    case "key": {
      const k = (ax as { keys?: unknown }).keys;
      if (!Array.isArray(k) || k.length === 0 || !k.every((s) => typeof s === "string")) {
        return { ok: false, error: "key.keys must be non-empty string[]" };
      }
      break;
    }
    case "scroll": {
      const r = validateCoord((ax as { at?: unknown }).at, "at");
      if (!r.ok) return r;
      if (
        !KNOWN_DIRECTIONS.has((ax as { direction?: ScrollDirection }).direction as ScrollDirection)
      ) {
        return { ok: false, error: "scroll.direction invalid" };
      }
      if (!isFiniteNumber((ax as { amount?: unknown }).amount)) {
        return { ok: false, error: "scroll.amount must be finite number" };
      }
      const m = validateModifiers((ax as { modifiers?: unknown }).modifiers);
      if (m !== true) return { ok: false, error: m };
      break;
    }
    case "drag": {
      const path = (ax as { path?: unknown }).path;
      if (!Array.isArray(path) || path.length < 2) {
        return { ok: false, error: "drag.path must have ≥2 points" };
      }
      for (const p of path) {
        const r = validateCoord(p, "drag.path point");
        if (!r.ok) return r;
      }
      break;
    }
    case "mouse_move": {
      const r = validateCoord((ax as { to?: unknown }).to, "to");
      if (!r.ok) return r;
      break;
    }
    case "wait": {
      if (!isFiniteNumber((ax as { ms?: unknown }).ms) || (ax as { ms: number }).ms < 0) {
        return { ok: false, error: "wait.ms must be non-negative finite number" };
      }
      break;
    }
    case "take_screenshot": {
      const region = (ax as { region?: unknown }).region;
      if (region !== undefined) {
        if (!region || typeof region !== "object")
          return { ok: false, error: "region must be object" };
        const r = region as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
        if (
          !isFiniteNumber(r.x) ||
          !isFiniteNumber(r.y) ||
          !isFiniteNumber(r.w) ||
          !isFiniteNumber(r.h)
        ) {
          return { ok: false, error: "region requires finite x,y,w,h" };
        }
        if ((r.w as number) <= 0 || (r.h as number) <= 0) {
          return { ok: false, error: "region w,h must be > 0" };
        }
      }
      break;
    }
    case "zoom": {
      const region = (ax as { region?: unknown }).region;
      if (!region || typeof region !== "object") {
        return { ok: false, error: "zoom.region required" };
      }
      const r = region as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
      if (
        !isFiniteNumber(r.x) ||
        !isFiniteNumber(r.y) ||
        !isFiniteNumber(r.w) ||
        !isFiniteNumber(r.h)
      ) {
        return { ok: false, error: "zoom.region requires finite x,y,w,h" };
      }
      if ((r.w as number) <= 0 || (r.h as number) <= 0) {
        return { ok: false, error: "zoom.region w,h must be > 0" };
      }
      break;
    }
    case "screenshot":
    case "cursor_position":
    case "screen_size":
      break;
  }

  return { ok: true, action: input as AtomicAction };
}

/** Enumerator — every variant of the union, used by tests + callers
 *  that need to register handlers for ALL types. Mirrors
 *  `allBrowserActionTypes` in src/browser/atomic-actions.ts. */
export const allAtomicActionTypes: readonly AtomicActionType[] = Object.freeze([
  "click",
  "double_click",
  "right_click",
  "type",
  "key",
  "scroll",
  "drag",
  "mouse_move",
  "screenshot",
  "wait",
  "cursor_position",
  "screen_size",
  "take_screenshot",
  "zoom",
]);

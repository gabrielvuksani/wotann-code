/**
 * Cursor Overlay — shared types.
 *
 * Mirrors the daemon contract from
 * `src/computer-use/virtual-cursor-pool.ts` + `cursor-sprite.ts`. The
 * pool emits per-tick `CursorFrame`s; the SSE consumer translates the
 * server-wire `cursor` event into `ComputerSessionEvent.kind ===
 * "cursor-move"` (see `desktop-app/src/daemon/sse-consumer.ts:102-111`).
 *
 * We keep this type local to the overlay package so the overlay can
 * evolve independently of the daemon: the inbound event is mapped to a
 * `CursorFrame` once at the hook boundary, then the rest of the
 * overlay deals only in `CursorFrame`s.
 *
 * Per project immutability rules (rules/coding-style.md), every field
 * is `readonly` and consumers never mutate frames in place — instead
 * they produce new frames via the interpolation hook.
 */

/**
 * Action verb emitted by the daemon's `cursor.emit` calls. Kept narrow
 * — adding a new action upstream requires bumping this union AND the
 * `actionToColor` map in `Cursor.tsx`. Forward-compat: unknown actions
 * coming over the wire default to "move" at the hook boundary.
 */
export type CursorAction = "move" | "click" | "scroll" | "hover";

/**
 * One snapshot of a virtual cursor at a specific moment. Comes either
 * from an SSE `cursor-move` event (the daemon's per-tick frame) or
 * from the 60 Hz interpolation step.
 *
 * `label` is OPTIONAL on the wire (the daemon currently doesn't emit
 * it — sessionId is the de-facto identifier). The overlay uses it to
 * render a short human-readable pill above the cursor; if missing we
 * fall back to the first 6 characters of the sessionId.
 *
 * `color` is REQUIRED by the overlay but the daemon does not emit it
 * either — we derive a stable color from the sessionId at the hook
 * boundary using a fast 32-bit hash so the same agent always gets the
 * same hue across sessions. Once the daemon starts emitting the
 * `CursorSprite` directly we can switch to a passthrough.
 */
export interface CursorFrame {
  readonly sessionId: string;
  readonly x: number;
  readonly y: number;
  readonly label?: string;
  readonly color: string;
  readonly timestamp: number;
  readonly action: CursorAction;
}

/**
 * Map keyed on sessionId — the canonical shape returned by the
 * `use-cursor-frames` hook and consumed by `CursorOverlay`.
 *
 * Map (rather than Record) so iteration order matches the order each
 * session was first seen, which keeps z-ordering stable when multiple
 * cursors overlap.
 */
export type CursorFrameMap = ReadonlyMap<string, CursorFrame>;

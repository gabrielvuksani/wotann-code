/**
 * use-frame-interpolation — 60 Hz tween between server-supplied frames.
 *
 * The daemon emits frames at the arbiter tick rate (50 Hz nominal, but
 * the wire can drop to 5–10 Hz under load — SSE keep-alive intervals
 * and network jitter both throttle delivery). Painting cursors at the
 * raw arrival rate looks janky. We interpolate locally at 60 Hz so the
 * overlay always looks smooth regardless of upstream cadence.
 *
 * Strategy: keep ONE `current` position per session, and on every
 * `requestAnimationFrame` move it a fraction of the distance toward
 * the most-recent target. The fraction (`STEP_PER_FRAME`) controls
 * responsiveness — too high and we mirror the jagged input; too low
 * and the cursor visibly lags behind. 0.25 gives ~4 frames to converge
 * on a target, which matches the daemon's own `LERP_STEP_PER_TICK`
 * (see `src/computer-use/virtual-cursor-pool.ts:134`).
 *
 * Output is a fresh `CursorFrameMap` returned by reference each rAF
 * tick; React picks up the change via setState and re-renders the
 * <Cursor> grid. We do NOT use refs to bypass React — the overlay is
 * already lightweight (one DOM node per cursor) and StrictMode-safe
 * code is easier to reason about than ref/imperative-DOM hybrids.
 *
 * Immutability: every interpolated frame is a NEW object. We never
 * mutate the inputs.
 */

import { useEffect, useState } from "react";

import type { CursorFrame, CursorFrameMap } from "./types";

/**
 * Fraction of remaining distance to close per animation frame.
 * Matches the daemon's per-tick lerp step so client + server motion
 * have similar visual cadence even when frame rates differ.
 */
const STEP_PER_FRAME = 0.25;

/**
 * Below this sub-pixel distance from the target, snap. Without snap
 * the asymptotic approach never quite hits the target and the cursor
 * appears to "vibrate" at sub-pixel offsets near rest.
 */
const ARRIVE_PIXELS = 0.5;

/**
 * Hook: given a map of target frames keyed by sessionId, returns a
 * map of interpolated frames at 60 Hz. The output map carries the
 * same keys as the input (sessions removed from `targets` are dropped
 * from the output on the next rAF — no orphaned ghosts).
 *
 * Returns a stable reference per rAF tick. Re-renders only happen
 * when the underlying positions change.
 */
export function useFrameInterpolation(targets: CursorFrameMap): CursorFrameMap {
  const [rendered, setRendered] = useState<CursorFrameMap>(() => new Map());

  useEffect(() => {
    let raf = 0;
    let cancelled = false;

    // Local mutable working copy. Kept outside the rendered state so
    // we don't queue a setState on every rAF — only when positions
    // visibly change.
    const working = new Map<string, CursorFrame>(rendered);

    const step = (): void => {
      if (cancelled) return;
      let changed = false;

      // Forward step: move every active cursor toward its target.
      for (const [sessionId, target] of targets) {
        const prev = working.get(sessionId);
        if (!prev) {
          // Brand-new session — spawn at the target so we don't
          // animate in from (0, 0).
          working.set(sessionId, { ...target });
          changed = true;
          continue;
        }

        // The non-positional fields (color, label, action) follow
        // the target instantly so a click flash isn't delayed by the
        // tween.
        const nextNonPos: CursorFrame = {
          ...prev,
          color: target.color,
          label: target.label,
          action: target.action,
          timestamp: target.timestamp,
        };

        const dx = target.x - prev.x;
        const dy = target.y - prev.y;
        const dist = Math.sqrt(dx * dx + dy * dy);

        let nx: number;
        let ny: number;
        if (dist <= ARRIVE_PIXELS) {
          nx = target.x;
          ny = target.y;
        } else {
          nx = prev.x + dx * STEP_PER_FRAME;
          ny = prev.y + dy * STEP_PER_FRAME;
        }

        if (nx !== prev.x || ny !== prev.y) {
          working.set(sessionId, { ...nextNonPos, x: nx, y: ny });
          changed = true;
        } else if (
          nextNonPos.color !== prev.color ||
          nextNonPos.label !== prev.label ||
          nextNonPos.action !== prev.action
        ) {
          working.set(sessionId, { ...nextNonPos, x: prev.x, y: prev.y });
          changed = true;
        }
      }

      // Backward step: drop cursors whose session has disappeared
      // from `targets`. Without this, a despawned agent's cursor
      // would stick around as a ghost.
      for (const sessionId of working.keys()) {
        if (!targets.has(sessionId)) {
          working.delete(sessionId);
          changed = true;
        }
      }

      if (changed) {
        // Snapshot to a fresh Map so React's reference-equality
        // check sees a new value. Without the clone, in-place
        // mutation would mean the setState would be a no-op and the
        // component would never re-render.
        setRendered(new Map(working));
      }

      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);

    return () => {
      cancelled = true;
      if (raf !== 0) cancelAnimationFrame(raf);
    };
    // `rendered` is intentionally excluded from deps — it changes on
    // every tick by design. Including it would restart the rAF loop
    // every frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets]);

  return rendered;
}

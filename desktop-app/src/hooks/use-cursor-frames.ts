/**
 * use-cursor-frames — subscribe to the daemon's per-session cursor
 * stream and expose a Map<sessionId, CursorFrame> for the overlay.
 *
 * Subscription mechanism
 * ──────────────────────
 * The daemon does NOT expose a dedicated `cursor.frames.subscribe`
 * JSON-RPC method as of the V9 sweep — instead, cursor frames are
 * multiplexed onto the existing `computer.session` event stream as
 * the `cursor` server frame type (see
 * `src/daemon/kairos-rpc.ts:6260-6315` for the emit site and
 * `desktop-app/src/daemon/sse-consumer.ts:324-342` for the typed
 * decoder). Because there is no cursor-only RPC subscription, this
 * hook opens an SSE consumer per session-id it is asked to follow.
 *
 * If a future daemon revision exposes `cursor.frames.subscribe` (or
 * the SSE endpoint moves to a single multi-session firehose), only
 * the connection-setup block in this file needs to change — the
 * shape returned to consumers (a stable Map keyed by sessionId) is
 * already independent of the transport.
 *
 * NOTE: the overlay is meant to live in a separate Tauri WebView
 * window with transparency + click-through. This hook does NOT
 * register that window — that would require src-tauri/ changes
 * which are out of scope for this commit. Instead it gives you a
 * ready-to-mount React surface; wire up via:
 *
 *   1. Add a new `cursor-overlay` window in `tauri.conf.json` with
 *      `transparent: true`, `decorations: false`, `alwaysOnTop:
 *      true`, `skipTaskbar: true`, and the HTML body set to render
 *      <CursorOverlay sessionIds={…} />.
 *   2. Toggle visibility from the main window via
 *      `commands.showAgentCursor()` (already wired by
 *      `useAgentCursor`).
 *   3. The host can also embed <CursorOverlay /> in any panel — the
 *      component is pointer-events: none and absolutely positioned
 *      so it composes safely on top of existing UI.
 *
 * Color assignment
 * ────────────────
 * The wire frame doesn't carry a color (the daemon `CursorSprite`
 * lives in the pool but isn't multiplexed onto the SSE stream).
 * We deterministically derive one from the sessionId so the same
 * agent always paints the same color across sessions and reconnects.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { createSseConsumer, type ComputerSessionEvent } from "../daemon/sse-consumer";
import type { CursorAction, CursorFrame, CursorFrameMap } from "../components/cursor-overlay/types";

const DEFAULT_DAEMON_BASE = "http://localhost:7531";

/**
 * Palette of 8 high-contrast HSL hues — matches the daemon's pool
 * max (`MAX_SESSIONS=8` in `virtual-cursor-pool.ts:60`). Chosen for
 * perceptual separation on both dark and light backgrounds.
 */
const PALETTE: readonly string[] = [
  "hsl(0, 80%, 55%)", // red
  "hsl(30, 90%, 55%)", // orange
  "hsl(50, 95%, 55%)", // yellow
  "hsl(140, 70%, 45%)", // green
  "hsl(190, 85%, 50%)", // cyan
  "hsl(220, 85%, 60%)", // blue
  "hsl(270, 75%, 60%)", // violet
  "hsl(320, 75%, 55%)", // magenta
];

/**
 * Fast deterministic 32-bit hash. Stable across JS engines so two
 * instances of the overlay (e.g. the main panel embed + a separate
 * Tauri window) agree on each session's color.
 */
function hashSessionId(sessionId: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < sessionId.length; i++) {
    h ^= sessionId.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function colorFor(sessionId: string): string {
  return PALETTE[hashSessionId(sessionId) % PALETTE.length] ?? PALETTE[0]!;
}

/**
 * Map the wire-level `cursor-move` action into the overlay's narrower
 * union. Hover doesn't exist on the wire today, but is in the overlay
 * union so a future enrichment doesn't break the renderer.
 */
function normalizeAction(action: "move" | "click" | "scroll"): CursorAction {
  return action;
}

export interface UseCursorFramesOptions {
  /**
   * Session ids to follow. Pass an empty array to disable all
   * subscriptions (every existing connection is closed; the returned
   * map empties on the next render).
   *
   * Stable by-reference is NOT required — internally we deep-compare
   * via a joined string so transient identity changes from inline
   * `[...x]` callers don't churn the effect.
   */
  readonly sessionIds: readonly string[];
  /** Defaults to `http://localhost:7531`. */
  readonly baseUrl?: string;
}

/**
 * Open one SSE consumer per sessionId in `sessionIds`. Returns a
 * Map<sessionId, CursorFrame> updated on every `cursor-move` event.
 */
export function useCursorFrames(options: UseCursorFramesOptions): CursorFrameMap {
  const { sessionIds, baseUrl = DEFAULT_DAEMON_BASE } = options;

  // Memoize the key to make the effect dep stable when callers pass
  // inline arrays.
  const key = useMemo(
    () => [...sessionIds].sort().join("|"),
    [sessionIds],
  );

  const [frames, setFrames] = useState<CursorFrameMap>(() => new Map());

  // We keep an internal working map across effect runs so that adding
  // a new session id doesn't wipe the existing per-session positions.
  const workingRef = useRef<Map<string, CursorFrame>>(new Map());

  useEffect(() => {
    const ids = key.length > 0 ? key.split("|") : [];
    if (ids.length === 0) {
      // No subscriptions requested — drain.
      workingRef.current = new Map();
      setFrames(new Map());
      return;
    }

    // Drop any stale entries for ids no longer requested.
    const allowed = new Set(ids);
    for (const sid of [...workingRef.current.keys()]) {
      if (!allowed.has(sid)) {
        workingRef.current.delete(sid);
      }
    }
    setFrames(new Map(workingRef.current));

    const consumers = ids.map((sessionId) => {
      const consumer = createSseConsumer({
        url: `${baseUrl}/events/computer-session?session=${encodeURIComponent(sessionId)}`,
        sessionId,
        onEvent: (event: ComputerSessionEvent) => {
          if (event.kind !== "cursor-move") return;
          const next: CursorFrame = {
            sessionId: event.sessionId,
            x: event.x,
            y: event.y,
            color: colorFor(event.sessionId),
            label: event.sessionId.slice(0, 6),
            timestamp: event.timestamp,
            action: normalizeAction(event.action),
          };
          // Mutate the working map in place — React state holds a
          // fresh clone via `new Map(...)` so the in-place mutation
          // is invisible to consumers.
          workingRef.current.set(event.sessionId, next);
          setFrames(new Map(workingRef.current));
        },
        onError: () => {
          // SSE consumer auto-reconnects. Surfacing the error here
          // would require an outer error boundary and the overlay
          // is a purely additive UX — silent fail keeps the rest of
          // the app from being affected.
        },
      });
      consumer.connect();
      return consumer;
    });

    return () => {
      for (const c of consumers) c.disconnect();
    };
  }, [key, baseUrl]);

  return frames;
}

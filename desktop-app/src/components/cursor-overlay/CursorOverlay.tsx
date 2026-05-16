/**
 * CursorOverlay — transparent, click-through React overlay that paints
 * one colored virtual cursor per active session.
 *
 * Purpose
 * ───────
 * Renders the "parallel agents on one desktop" view: the daemon's
 * `VirtualCursorPool` (see `src/computer-use/virtual-cursor-pool.ts`)
 * emits `CursorFrame` events for every active session; this component
 * is the React surface that subscribes (via `useCursorFrames`) and
 * paints the frames.
 *
 * End-to-end wiring (LIVE — verified in this codebase)
 * ────────────────────────────────────────────────────
 *
 *   1. Tauri window registered as `cursor-overlay` in
 *      `desktop-app/src-tauri/tauri.conf.json:25` (transparent,
 *      always-on-top, fullscreen, click-through via
 *      `acceptFirstMouse: false`).
 *
 *   2. The window loads `desktop-app/cursor-overlay.html` whose Vite
 *      entry (`desktop-app/src/cursor-overlay-entry.tsx`) mounts this
 *      component into the document root.
 *
 *   3. Rust commands in `desktop-app/src-tauri/src/cursor_overlay.rs`
 *      (`show_agent_cursor`, `move_agent_cursor`, `hide_agent_cursor`,
 *      `destroy_agent_cursor`, `set_agent_cursor_action`) drive
 *      visibility + emit `cursor-action` events the frontend listens to.
 *
 *   4. Esc closes the overlay window via the Tauri global-shortcut
 *      plugin AND via the in-window keydown handler this component
 *      installs. Both paths call `props.onDismiss`.
 *
 * Embedding inside a normal panel
 * ───────────────────────────────
 * The component can also be embedded inside any panel — it
 * absolutely-positions itself against the nearest positioned ancestor
 * (the host should give it `position: relative`). Used by the
 * Workshop's `ComputerSessionPanel` to preview the cursor swarm over
 * a captured screenshot, in addition to the live overlay window.
 */

import { useEffect, type ReactElement } from "react";

import { useCursorFrames } from "../../hooks/use-cursor-frames";
import { Cursor } from "./Cursor";
import { useFrameInterpolation } from "./use-frame-interpolation";

export interface CursorOverlayProps {
  /**
   * Session ids whose cursors should be rendered. Order is not
   * significant — z-order is determined by Map insertion order in
   * the underlying frames hook.
   */
  readonly sessionIds: readonly string[];
  /**
   * Optional daemon base URL. Defaults to `http://localhost:7531`.
   */
  readonly baseUrl?: string;
  /**
   * Called when the user presses Esc inside the overlay window. The
   * host is responsible for closing the WebView (we can't directly
   * call `getCurrentWindow().close()` here because that would couple
   * the component to Tauri and break local unit tests).
   *
   * Optional: when omitted, Esc does nothing.
   */
  readonly onDismiss?: () => void;
  /**
   * Optional renderer test hook — overrides the rAF interpolator and
   * paints the raw target frames directly. Used only by the test
   * suite to avoid timer-based flakiness. Production callers MUST
   * leave this `undefined`.
   */
  readonly _skipInterpolation?: boolean;
}

export function CursorOverlay(props: CursorOverlayProps): ReactElement {
  const { sessionIds, baseUrl, onDismiss, _skipInterpolation = false } = props;

  const targets = useCursorFrames({ sessionIds, baseUrl });
  // Always call both hooks (rules-of-hooks) but only paint from
  // interpolated when `_skipInterpolation` is false. Interpolation
  // is lightweight even when bypassed — the rAF loop exits early
  // once `targets` stops changing.
  const interpolated = useFrameInterpolation(targets);
  const painted = _skipInterpolation ? targets : interpolated;

  // Esc-to-dismiss. Bound on `window` so it fires regardless of
  // which child element has (theoretically) focus — the overlay has
  // pointer-events: none so nothing inside it should receive
  // keyboard focus, but Tauri may still bubble OS-level Esc here.
  useEffect(() => {
    if (!onDismiss) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);

  // Root is fixed-positioned, full-viewport, transparent, click-through.
  // `inset: 0` covers the entire window without specifying width/height
  // explicitly so it auto-fits a fullscreen Tauri window.
  return (
    <div
      data-testid="wotann-cursor-overlay"
      style={{
        position: "fixed",
        inset: 0,
        pointerEvents: "none",
        background: "transparent",
        // High enough to stay above any embedded host UI; low enough
        // that the OS-managed taskbar/dock still wins.
        zIndex: 2147483000,
        overflow: "hidden",
      }}
    >
      {/* CSS keyframes for the click/scroll rings. Inlined so the
          component is self-contained — no separate .css file means
          a host can import this in a Tauri window without a
          PostCSS pipeline. */}
      <style>{`
        @keyframes wotann-cursor-click-pulse {
          0% { transform: scale(0.6); opacity: 0.9; }
          100% { transform: scale(2.4); opacity: 0; }
        }
        @keyframes wotann-cursor-scroll-pulse {
          0% { transform: scale(0.9); opacity: 0.7; }
          50% { transform: scale(1.3); opacity: 0.4; }
          100% { transform: scale(0.9); opacity: 0.7; }
        }
        .wotann-cursor-ring--click {
          animation: wotann-cursor-click-pulse 320ms ease-out forwards;
        }
        .wotann-cursor-ring--scroll {
          animation: wotann-cursor-scroll-pulse 800ms ease-in-out infinite;
        }
      `}</style>
      {[...painted.values()].map((frame) => (
        <Cursor key={frame.sessionId} frame={frame} />
      ))}
    </div>
  );
}

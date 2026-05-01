/**
 * useAgentCursor — subscribe to a computer-use session's cursor stream
 * and visualize the agent's pointer via the desktop-app cursor overlay.
 *
 * Closes the HIGH-severity Tauri zombie cluster from the Round-13
 * cross-platform parity audit: `show_agent_cursor`, `move_agent_cursor`,
 * `hide_agent_cursor`, `destroy_agent_cursor` were registered in
 * `desktop-app/src-tauri/src/lib.rs:233-236` and fully implemented in
 * `cursor_overlay.rs` since Round 6, but had ZERO callers in the
 * frontend. This hook makes the overlay visible to the user during
 * any active computer-use session — so you can SEE where the agent is
 * about to click before it commits the action.
 *
 * Behavior
 * ────────
 * - On `sessionId` set: shows the overlay (no-op if already shown).
 * - For every `cursor-move` event in the SSE stream: forwards (x, y)
 *   to `move_agent_cursor`. Click/scroll events flash the overlay
 *   briefly via a CSS class on the overlay HTML (handled in
 *   cursor-overlay.html itself; the move call is enough to keep the
 *   overlay positioned correctly).
 * - On `sessionId` cleared OR component unmount: hides the overlay
 *   (does NOT destroy — destroying tears down the WebView, which is
 *   expensive to reopen for the next session).
 *
 * The hook is independent of `useComputerSession` so it can be
 * mounted by any panel that has a session id, including overlays
 * that don't render the full event timeline.
 *
 * Parameters
 * ──────────
 * @param sessionId  Active session id, or `null` to hide the overlay.
 * @param baseUrl    Optional daemon base URL for the SSE endpoint.
 *                   Defaults to `http://localhost:7531`.
 */

import { useEffect, useRef } from "react";

import { commands } from "./useTauriCommand";
import { createSseConsumer, type ComputerSessionEvent } from "../daemon/sse-consumer";

const DEFAULT_DAEMON_BASE = "http://localhost:7531";

export function useAgentCursor(
  sessionId: string | null,
  baseUrl: string = DEFAULT_DAEMON_BASE,
): void {
  // Track whether we've already invoked `show_agent_cursor` so we
  // don't re-show every render. Tauri's create_window is idempotent,
  // but show is cheap enough that the de-dup is purely about avoiding
  // round-trip noise.
  const overlayVisible = useRef(false);

  useEffect(() => {
    if (!sessionId) {
      // Session went away — hide the overlay best-effort.
      if (overlayVisible.current) {
        void commands.hideAgentCursor().catch(() => {
          // Hook fails closed — overlay invisibility is a UX nit,
          // not a correctness issue.
        });
        overlayVisible.current = false;
      }
      return;
    }

    let cancelled = false;

    void commands.showAgentCursor()
      .then(() => {
        if (!cancelled) overlayVisible.current = true;
      })
      .catch(() => {
        // Overlay may not be supported on this platform (e.g. headless
        // or Wayland without compositor). Silent — the rest of the
        // session UI is unaffected.
      });

    const consumer = createSseConsumer({
      url: `${baseUrl}/events/computer-session?session=${encodeURIComponent(sessionId)}`,
      sessionId,
      onEvent: (event: ComputerSessionEvent) => {
        if (event.kind !== "cursor-move") return;
        if (cancelled) return;
        // Round-trip the (x, y) to the Tauri side. Errors here mean
        // the overlay was destroyed between events; we just stop
        // calling. Don't re-show — the next sessionId-change effect
        // run will show again if needed.
        void commands.moveAgentCursor(event.x, event.y).catch(() => {
          overlayVisible.current = false;
        });
        // Round 20 — color-code by action (move/click/scroll). We
        // fire-and-forget; failures here are cosmetic only.
        void commands.setAgentCursorAction(event.action).catch(() => {
          /* swallowed — overlay shows the move/purple default */
        });
      },
      onError: () => {
        // Network blip — the consumer auto-reconnects with backoff.
        // We don't surface here because the hook is purely additive
        // UI (overlay), not a critical path.
      },
    });

    consumer.connect();

    return () => {
      cancelled = true;
      consumer.disconnect();
      // Do NOT destroy the overlay on unmount — that tears down the
      // WebView and incurs ~200ms to reopen on the next session.
      // hideAgentCursor() is enough for the user-facing teardown.
      if (overlayVisible.current) {
        void commands.hideAgentCursor().catch(() => {
          /* swallowed — UX nit */
        });
        overlayVisible.current = false;
      }
    };
  }, [sessionId, baseUrl]);
}

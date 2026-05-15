/**
 * cursor-overlay-entry — Vite/React entry point for the standalone
 * Tauri overlay window labelled `cursor-overlay`.
 *
 * Role in the system
 * ──────────────────
 * The daemon's `VirtualCursorPool` emits per-session cursor frames to
 * any client that opens the SSE endpoint `/events/computer-session?
 * session=<id>`. The <CursorOverlay /> React component already
 * subscribes (via `useCursorFrames`) and renders the frames as
 * colored arrows on a click-through, transparent surface. What was
 * missing — and what this file closes — is the Tauri WebView window
 * + JS bootstrap that actually mounts the component on top of the
 * user's desktop.
 *
 * Two session-id channels — host can pick either or both
 * ──────────────────────────────────────────────────────
 * The host that launched the overlay window needs to tell the
 * overlay which sessions to follow. We accept two channels so the
 * host isn't forced into one shape:
 *
 *   1. Query string `?sessions=id1,id2,id3` (initial mount).
 *      Useful when the host knows the session list at window-creation
 *      time and can construct the URL via `WebviewWindowBuilder::url`.
 *
 *   2. Runtime Tauri event `cursor-overlay:set-sessions` with payload
 *      `{ sessionIds: string[] }`. Useful when sessions spawn/despawn
 *      after the overlay is already visible — the React tree
 *      re-renders without re-creating the WebView.
 *
 * Both channels share the same state setter, so the latest input
 * wins. Channel 1 is read once at boot; channel 2 keeps firing for
 * the life of the window.
 *
 * Dismiss path
 * ────────────
 * `onDismiss` (Esc inside the overlay) calls `hide()` on the current
 * Tauri window. We DO NOT destroy — destroying tears down the WebView
 * and incurs a ~200 ms re-create cost on the next show, matching the
 * cost trade-off already documented in `useAgentCursor`.
 *
 * Why not just use the App component?
 * ───────────────────────────────────
 * The main WOTANN window mounts the full <App />, which is hundreds
 * of components, Monaco workers, zustand stores, etc. — far too heavy
 * for an overlay that draws ~8 cursors. This entry mounts ONLY the
 * overlay, so its bundle stays tiny and its memory footprint matches
 * the legacy single-cursor HTML page.
 */

import { createRoot } from "react-dom/client";
import { useEffect, useState, type ReactElement } from "react";

import { CursorOverlay } from "./components/cursor-overlay/CursorOverlay";

/**
 * Parse the `?sessions=...` query string into an array of session
 * IDs. Empty or malformed input yields an empty array (the overlay
 * still mounts — it just doesn't subscribe to any sessions, which is
 * the correct behavior for "waiting for the host to push a list").
 */
function parseSessionsFromUrl(search: string): readonly string[] {
  // URLSearchParams handles encoding + the leading `?` for us.
  const params = new URLSearchParams(search);
  const raw = params.get("sessions");
  if (raw === null || raw.length === 0) return [];
  // Allow comma-separated values: `?sessions=a,b,c`. Trim each entry
  // and drop empties so trailing commas don't yield ghost ids.
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

interface SetSessionsPayload {
  readonly sessionIds: readonly string[];
}

/**
 * Type guard for the runtime Tauri-event payload. Strict shape check
 * so a malformed event doesn't poison the React state with a non-array.
 */
function isSetSessionsPayload(value: unknown): value is SetSessionsPayload {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const ids = record.sessionIds;
  if (!Array.isArray(ids)) return false;
  return ids.every((entry) => typeof entry === "string");
}

/**
 * Best-effort hide of the current Tauri window. Imported lazily so
 * unit tests (which don't have `@tauri-apps/api` available outside a
 * webview) don't blow up at module-evaluation time. Silently swallows
 * errors — if Tauri isn't injected, the Esc still does nothing
 * harmful.
 */
async function hideCurrentWindow(): Promise<void> {
  try {
    const mod = await import("@tauri-apps/api/window");
    await mod.getCurrentWindow().hide();
  } catch {
    // No Tauri runtime (e.g. dev-time vite preview) — silent.
  }
}

/**
 * Root component for the overlay window. Owns the live `sessionIds`
 * state and wires it to both channels (URL + runtime event).
 */
function OverlayRoot(): ReactElement {
  const [sessionIds, setSessionIds] = useState<readonly string[]>(() =>
    parseSessionsFromUrl(window.location.search),
  );

  // Subscribe to runtime updates. The host emits the event by calling
  //   import { emit } from "@tauri-apps/api/event";
  //   await emit("cursor-overlay:set-sessions", { sessionIds: [...] });
  // The label-scoped form `emit_to("cursor-overlay", ...)` is also
  // supported by Tauri's event bus.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    void (async () => {
      try {
        const eventMod = await import("@tauri-apps/api/event");
        const handle = await eventMod.listen<unknown>(
          "cursor-overlay:set-sessions",
          (event) => {
            if (!isSetSessionsPayload(event.payload)) return;
            setSessionIds(event.payload.sessionIds);
          },
        );
        if (cancelled) {
          handle();
        } else {
          unlisten = handle;
        }
      } catch {
        // No Tauri event API — fall back to URL-only channel.
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten !== null) unlisten();
    };
  }, []);

  return (
    <CursorOverlay
      sessionIds={sessionIds}
      onDismiss={() => {
        void hideCurrentWindow();
      }}
    />
  );
}

const rootEl = document.getElementById("root");
if (rootEl !== null) {
  createRoot(rootEl).render(<OverlayRoot />);
}

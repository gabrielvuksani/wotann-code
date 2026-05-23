/**
 * cursor-overlay-bridge — push the active session IDs from the host
 * window to the standalone cursor-overlay Tauri window.
 *
 * The overlay (see `cursor-overlay-entry.tsx`) renders one cursor per
 * session ID it's told about. The host that owns the running fleet
 * (FleetDashboard, ComputerUseControlPanel) is the only place that
 * knows which sessions are currently active, so it has to push the
 * list. This module isolates the Tauri-event plumbing so the React
 * tree stays unaware of the IPC mechanism.
 *
 * Runtime-gated import of `@tauri-apps/api/event`:
 *   1. Unit tests run in a jsdom environment without Tauri injected.
 *   2. Dev-mode preview via plain `vite` also lacks the runtime.
 * Both contexts must be allowed to import this module without throwing
 * at evaluation time; the silent-noop in those cases matches the
 * pattern used by the overlay's own `hideCurrentWindow`.
 *
 * Filtering rule: only sessions whose lifecycle is producing live
 * cursor frames belong on the overlay. We treat "running" as the only
 * frame-emitting state. queued/paused/completed/failed contribute no
 * frames, so including them would just bloat the overlay's SSE
 * subscription set and consume daemon connections for nothing.
 */

export type FleetSessionStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "failed";

export interface CursorOverlaySource {
  readonly id: string;
  readonly status: FleetSessionStatus;
}

const OVERLAY_EVENT_NAME = "cursor-overlay:set-sessions" as const;

function isInsideTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Reduce a heterogeneous fleet snapshot to the session IDs that should
 * be rendered as cursors. Pure function — exported so the caller can
 * memoize equality and skip a re-emit when the array didn't change.
 */
export function selectActiveSessionIds(
  agents: readonly CursorOverlaySource[],
): readonly string[] {
  return Object.freeze(
    agents
      .filter((a) => a.status === "running")
      .map((a) => a.id)
      .filter((id) => typeof id === "string" && id.length > 0),
  );
}

/**
 * Two-array equality helper. The overlay-emit useEffect uses this to
 * decide whether the latest fleet update materially changed the
 * cursor set. Avoids spamming Tauri's event bus on irrelevant churn
 * (a `progress` field bumping doesn't need a re-emit).
 */
export function sessionIdsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Emit `cursor-overlay:set-sessions` with the given session IDs. Lazy-
 * imports the Tauri event API so this module is safe to load in
 * non-Tauri contexts (tests, vite dev-mode). Returns true on a
 * successful emit, false on any failure — the caller treats false as
 * "no overlay attached, ignore."
 *
 * Use Tauri's `emit` rather than `emitTo`: the overlay listens on the
 * global bus and filters by event name, which keeps the call site
 * decoupled from the overlay's window label and lets the overlay
 * rename itself without churning every caller.
 */
export async function emitOverlaySessions(
  sessionIds: readonly string[],
): Promise<boolean> {
  if (!isInsideTauri()) {
    return false;
  }
  try {
    const eventMod = await import("@tauri-apps/api/event");
    await eventMod.emit(OVERLAY_EVENT_NAME, {
      sessionIds: [...sessionIds],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Convenience: pipeline (snapshot → select → emit) for callers that
 * just want to forward whatever they have. Returns the IDs that were
 * pushed so the caller can stash them for its own equality check.
 */
export async function pushFleetToOverlay(
  agents: readonly CursorOverlaySource[],
): Promise<readonly string[]> {
  const ids = selectActiveSessionIds(agents);
  await emitOverlaySessions(ids);
  return ids;
}

/**
 * Smart Apply panel — Cody per-file accept/skip queue.
 *
 * WHAT
 *   Sourcegraph Cody's "Smart Apply" reviews multi-file diffs file-
 *   by-file, letting the user accept, skip, or hand-edit each patch
 *   before applying. This module is the data-shape that drives that
 *   UI. The renderer consumes the `render(state)` output; the engine
 *   consumes the queue.
 *
 *   Pure data. Pure transitions. NO file I/O. NO mutation. The
 *   desktop renderer wires this into the Tauri panel; the test suite
 *   exercises every transition without touching disk.
 *
 * SHAPE
 *   Each PatchEntry:
 *     { id, path, beforeText, afterText, summary }
 *
 *   State:
 *     { queue: PatchEntry[], appliedIds: Set<string>, skippedIds: Set<string>, currentIdx }
 *
 *   Transitions return NEW state objects (immutable). `currentIdx`
 *   advances to the next not-yet-decided index after each transition.
 *
 * REFERENCE
 *   Round 58 competitor analysis — Cody Smart Apply per-file.
 */

// -- Types -------------------------------------------------------------------

export interface PatchEntry {
  readonly id: string;
  readonly path: string;
  readonly beforeText: string;
  readonly afterText: string;
  readonly summary: string;
}

/**
 * Smart Apply state. `appliedIds`/`skippedIds` are Sets but immutable
 * by convention — every transition returns a NEW Set, never mutates.
 */
export interface SmartApplyState {
  readonly queue: ReadonlyArray<PatchEntry>;
  readonly appliedIds: ReadonlySet<string>;
  readonly skippedIds: ReadonlySet<string>;
  readonly currentIdx: number;
}

/**
 * Render shape — what the UI consumes. Decoupled from transitions
 * so the renderer can re-render on any state change.
 */
export interface SmartApplyRender {
  readonly currentEntry: PatchEntry | null;
  readonly remainingCount: number;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly totalCount: number;
  readonly progressPct: number;
  readonly done: boolean;
}

// -- Constructors ------------------------------------------------------------

/**
 * Initialize the state from a queue of patches. Pure.
 */
export function initSmartApplyState(queue: ReadonlyArray<PatchEntry>): SmartApplyState {
  return Object.freeze({
    queue: Object.freeze([...queue]),
    appliedIds: Object.freeze(new Set<string>()),
    skippedIds: Object.freeze(new Set<string>()),
    currentIdx: queue.length === 0 ? -1 : 0,
  });
}

// -- Pure transitions --------------------------------------------------------

function nextDecidedIdx(
  queue: ReadonlyArray<PatchEntry>,
  applied: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
  startFrom: number,
): number {
  for (let i = startFrom; i < queue.length; i++) {
    const entry = queue[i];
    if (entry === undefined) continue;
    if (applied.has(entry.id) || skipped.has(entry.id)) continue;
    return i;
  }
  return -1;
}

/**
 * Mark the current entry as applied. Returns a NEW state.
 * No-op if no current entry.
 */
export function acceptCurrent(state: SmartApplyState): SmartApplyState {
  const idx = state.currentIdx;
  if (idx < 0 || idx >= state.queue.length) return state;
  const entry = state.queue[idx];
  if (entry === undefined) return state;

  const newApplied = new Set(state.appliedIds);
  newApplied.add(entry.id);
  const nextIdx = nextDecidedIdx(state.queue, newApplied, state.skippedIds, idx + 1);

  return Object.freeze({
    queue: state.queue,
    appliedIds: Object.freeze(newApplied),
    skippedIds: state.skippedIds,
    currentIdx: nextIdx,
  });
}

/**
 * Mark the current entry as skipped. Returns a NEW state.
 */
export function skipCurrent(state: SmartApplyState): SmartApplyState {
  const idx = state.currentIdx;
  if (idx < 0 || idx >= state.queue.length) return state;
  const entry = state.queue[idx];
  if (entry === undefined) return state;

  const newSkipped = new Set(state.skippedIds);
  newSkipped.add(entry.id);
  const nextIdx = nextDecidedIdx(state.queue, state.appliedIds, newSkipped, idx + 1);

  return Object.freeze({
    queue: state.queue,
    appliedIds: state.appliedIds,
    skippedIds: Object.freeze(newSkipped),
    currentIdx: nextIdx,
  });
}

/**
 * Replace the current entry's `afterText` with the user's edited
 * version. Returns a NEW state with the queue updated. Does not
 * advance currentIdx — user typically accepts or skips after editing.
 */
export function editCurrent(state: SmartApplyState, newAfterText: string): SmartApplyState {
  const idx = state.currentIdx;
  if (idx < 0 || idx >= state.queue.length) return state;
  const entry = state.queue[idx];
  if (entry === undefined) return state;

  const newQueue = state.queue.map((e, i) =>
    i === idx
      ? Object.freeze({
          id: e.id,
          path: e.path,
          beforeText: e.beforeText,
          afterText: newAfterText,
          summary: e.summary,
        })
      : e,
  );
  return Object.freeze({
    queue: Object.freeze(newQueue),
    appliedIds: state.appliedIds,
    skippedIds: state.skippedIds,
    currentIdx: idx,
  });
}

// -- Render ------------------------------------------------------------------

export function render(state: SmartApplyState): SmartApplyRender {
  const total = state.queue.length;
  const applied = state.appliedIds.size;
  const skipped = state.skippedIds.size;
  const remaining = total - applied - skipped;
  const idx = state.currentIdx;
  const currentEntry = idx >= 0 && idx < total ? (state.queue[idx] ?? null) : null;
  const progressPct = total === 0 ? 100 : Math.round(((applied + skipped) / total) * 100);
  return Object.freeze({
    currentEntry,
    remainingCount: remaining,
    appliedCount: applied,
    skippedCount: skipped,
    totalCount: total,
    progressPct,
    done: remaining === 0,
  });
}

/**
 * turn-finalize — clear lingering hook indicators on turn finalize (codex d5547948).
 *
 * Background: When a user interrupts a turn (Esc / SIGINT) while a pre/post-tool
 * hook is still rendering its progress row, the indicator never reaches the
 * "completed" state and remains visible across subsequent turns. This module
 * provides the pure algorithm that drops those orphaned hook cells.
 *
 * Design:
 *   - This file is the algorithm only. UI binding (raven/Ink/iOS HUD) is a
 *     follow-up PR. Keeping the function pure + dependency-free lets each
 *     surface call it however it wires its render loop.
 *   - Immutable: returns a new state object; never mutates the input.
 *   - Identity-preserving: when nothing changes, returns the same array
 *     references so React/Ink memoization stays cheap.
 *
 * Contract:
 *   - `clearLingeringHookRows(state, currentTurn)` returns a new state where
 *     every `active_hook_cell` whose `turnId` <= `currentTurn` and whose
 *     status is not "completed" is dropped. Future-turn hook cells (e.g. a
 *     race where a downstream hook scheduled itself for the next turn) are
 *     preserved untouched.
 *   - "completed" is the terminal status; "running" / "queued" / "errored"
 *     all get dropped because the turn is over and they will never finish
 *     in the user-visible stream.
 *
 * Ported from: openai/codex commit d5547948 (codex-rs/tui/src/chatwidget.rs).
 */

// ── Public types ─────────────────────────────────────────

export type HookCellStatus = "queued" | "running" | "completed" | "errored";

export interface ActiveHookCell {
  /** Stable id; used for React/Ink keying. */
  readonly id: string;
  /** Turn this cell was scheduled for. */
  readonly turnId: number;
  /** Hook event name, e.g. "PreToolUse" / "PostToolUse". */
  readonly hookName: string;
  /** Current lifecycle state. */
  readonly status: HookCellStatus;
  /** Optional one-line label rendered in the row. */
  readonly label?: string;
  /** Wall-clock ms when the cell was created. */
  readonly startedAt: number;
}

export interface TurnFinalizeState {
  /** Hook cells currently visible in the TUI. */
  readonly activeHookCells: readonly ActiveHookCell[];
}

// ── Pure algorithm ───────────────────────────────────────

/**
 * Drop hook cells from prior or current turns that never reached "completed".
 *
 * @param state - Current TUI state (read-only).
 * @param currentTurn - The turn id being finalized.
 * @returns A new state when changes are needed, or the original state when nothing applies.
 */
export function clearLingeringHookRows(
  state: TurnFinalizeState,
  currentTurn: number,
): TurnFinalizeState {
  const cells = state.activeHookCells;
  if (cells.length === 0) return state;

  const kept: ActiveHookCell[] = [];
  let dropped = 0;
  for (const cell of cells) {
    if (cell.turnId <= currentTurn && cell.status !== "completed") {
      dropped += 1;
      continue;
    }
    kept.push(cell);
  }
  if (dropped === 0) return state;
  return { ...state, activeHookCells: kept };
}

// ── Inspection helpers ───────────────────────────────────

/**
 * Returns true when `clearLingeringHookRows` would change `state` for `currentTurn`.
 * Useful for dispatch-on-change wiring without paying the allocation cost twice.
 */
export function hasLingeringHookRows(state: TurnFinalizeState, currentTurn: number): boolean {
  for (const cell of state.activeHookCells) {
    if (cell.turnId <= currentTurn && cell.status !== "completed") return true;
  }
  return false;
}

/**
 * Returns the cell ids that would be dropped — useful for dispatching
 * cancellation events or telemetry counters before the state mutation lands.
 */
export function lingeringHookRowIds(
  state: TurnFinalizeState,
  currentTurn: number,
): readonly string[] {
  const out: string[] = [];
  for (const cell of state.activeHookCells) {
    if (cell.turnId <= currentTurn && cell.status !== "completed") {
      out.push(cell.id);
    }
  }
  return out;
}

/**
 * Unit tests for `clearLingeringHookRows` (codex d5547948 port).
 *
 * Coverage:
 *   - Empty state stays empty (identity preserved).
 *   - Running/queued/errored cells from current turn are dropped.
 *   - Completed cells from current turn are kept.
 *   - Future-turn cells are preserved untouched.
 *   - Identity preservation when nothing changes (memoization-friendly).
 *   - hasLingeringHookRows / lingeringHookRowIds match drop logic.
 *   - Pure: same input → same output across multiple calls.
 */

import { describe, expect, it } from "vitest";
import {
  clearLingeringHookRows,
  hasLingeringHookRows,
  lingeringHookRowIds,
  type ActiveHookCell,
  type TurnFinalizeState,
} from "../../src/ui/turn-finalize.js";

const cell = (overrides: Partial<ActiveHookCell> & { id: string }): ActiveHookCell => ({
  id: overrides.id,
  turnId: overrides.turnId ?? 1,
  hookName: overrides.hookName ?? "PreToolUse",
  status: overrides.status ?? "running",
  ...(overrides.label !== undefined ? { label: overrides.label } : {}),
  startedAt: overrides.startedAt ?? 1_000_000,
});

describe("clearLingeringHookRows", () => {
  it("returns the same state when there are no active cells", () => {
    const state: TurnFinalizeState = { activeHookCells: [] };
    expect(clearLingeringHookRows(state, 1)).toBe(state);
  });

  it("drops running cells from the finalized turn", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [cell({ id: "a", turnId: 1, status: "running" })],
    };
    const result = clearLingeringHookRows(state, 1);
    expect(result.activeHookCells).toHaveLength(0);
  });

  it("drops queued and errored cells too", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [
        cell({ id: "q", status: "queued" }),
        cell({ id: "e", status: "errored" }),
      ],
    };
    const result = clearLingeringHookRows(state, 1);
    expect(result.activeHookCells).toHaveLength(0);
  });

  it("keeps completed cells from the current turn", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [
        cell({ id: "done", status: "completed", turnId: 1 }),
        cell({ id: "stuck", status: "running", turnId: 1 }),
      ],
    };
    const result = clearLingeringHookRows(state, 1);
    expect(result.activeHookCells.map((c) => c.id)).toEqual(["done"]);
  });

  it("preserves future-turn cells untouched", () => {
    const futureCell = cell({ id: "future", status: "running", turnId: 5 });
    const state: TurnFinalizeState = {
      activeHookCells: [
        cell({ id: "stuck", status: "running", turnId: 1 }),
        futureCell,
      ],
    };
    const result = clearLingeringHookRows(state, 1);
    expect(result.activeHookCells).toEqual([futureCell]);
  });

  it("returns identical state reference when nothing changes", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [cell({ id: "done", status: "completed", turnId: 1 })],
    };
    expect(clearLingeringHookRows(state, 1)).toBe(state);
  });

  it("is pure — same input produces same output across calls", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [
        cell({ id: "a", status: "running", turnId: 1 }),
        cell({ id: "b", status: "completed", turnId: 1 }),
      ],
    };
    const r1 = clearLingeringHookRows(state, 1);
    const r2 = clearLingeringHookRows(state, 1);
    expect(r1.activeHookCells).toEqual(r2.activeHookCells);
    // Original untouched.
    expect(state.activeHookCells).toHaveLength(2);
  });

  it("does not mutate the input array", () => {
    const cells: ActiveHookCell[] = [cell({ id: "x", status: "running", turnId: 1 })];
    const state: TurnFinalizeState = { activeHookCells: cells };
    clearLingeringHookRows(state, 1);
    expect(cells).toHaveLength(1);
  });
});

describe("hasLingeringHookRows", () => {
  it("returns true when at least one running cell exists for this turn", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [cell({ id: "x", status: "running", turnId: 1 })],
    };
    expect(hasLingeringHookRows(state, 1)).toBe(true);
  });

  it("returns false when only completed cells exist", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [cell({ id: "x", status: "completed", turnId: 1 })],
    };
    expect(hasLingeringHookRows(state, 1)).toBe(false);
  });

  it("returns false on empty state", () => {
    expect(hasLingeringHookRows({ activeHookCells: [] }, 1)).toBe(false);
  });
});

describe("lingeringHookRowIds", () => {
  it("returns ids of cells that would be dropped", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [
        cell({ id: "a", status: "running", turnId: 1 }),
        cell({ id: "b", status: "completed", turnId: 1 }),
        cell({ id: "c", status: "queued", turnId: 1 }),
      ],
    };
    expect(lingeringHookRowIds(state, 1)).toEqual(["a", "c"]);
  });

  it("returns [] when no cells are lingering", () => {
    const state: TurnFinalizeState = {
      activeHookCells: [cell({ id: "x", status: "completed", turnId: 1 })],
    };
    expect(lingeringHookRowIds(state, 1)).toEqual([]);
  });
});

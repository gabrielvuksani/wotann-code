/**
 * Unit tests for supersedeCheckpoint (deer-flow 17447fc port).
 *
 * Coverage:
 *   - Restored snapshot becomes the new HEAD.
 *   - Old HEAD has headPointer cleared (still in array).
 *   - restoredFromId is recorded.
 *   - Original input array untouched.
 *   - Throws on missing restoreId.
 *   - Throws on id collision.
 *   - currentHead / isSingleHead invariants hold.
 *   - Multiple supersedes preserve audit trail.
 */

import { describe, expect, it } from "vitest";
import {
  supersedeCheckpoint,
  currentHead,
  isSingleHead,
  CheckpointNotFoundError,
  CheckpointIdCollisionError,
  type Checkpoint,
} from "../../src/storage/checkpoint-supersede.js";

const cp = (overrides: Partial<Checkpoint> & { id: string }): Checkpoint => ({
  id: overrides.id,
  createdAt: overrides.createdAt ?? 1000,
  ...(overrides.restoredFromId !== undefined ? { restoredFromId: overrides.restoredFromId } : {}),
  headPointer: overrides.headPointer ?? false,
  payload: overrides.payload ?? null,
});

describe("supersedeCheckpoint", () => {
  it("creates a new HEAD and clears the old HEAD", () => {
    const before: readonly Checkpoint[] = [
      cp({ id: "old-1", createdAt: 1000, payload: "v1" }),
      cp({ id: "newer", createdAt: 2000, headPointer: true, payload: "v2" }),
    ];
    const r = supersedeCheckpoint(before, "old-1", "rolled-back-1", { now: 3000 });
    expect(r.newHead.id).toBe("rolled-back-1");
    expect(r.newHead.headPointer).toBe(true);
    expect(r.newHead.payload).toBe("v1");
    expect(r.newHead.restoredFromId).toBe("old-1");
    expect(r.newHead.createdAt).toBe(3000);
    // Old HEAD has flag cleared, but is still in array.
    const newer = r.checkpoints.find((c) => c.id === "newer");
    expect(newer?.headPointer).toBe(false);
  });

  it("preserves the audit trail — all old checkpoints remain", () => {
    const before: readonly Checkpoint[] = [
      cp({ id: "a", createdAt: 1 }),
      cp({ id: "b", createdAt: 2, headPointer: true }),
    ];
    const r = supersedeCheckpoint(before, "a", "c");
    expect(r.checkpoints.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("does not mutate the input array", () => {
    const before: readonly Checkpoint[] = [
      cp({ id: "a", headPointer: true, payload: { x: 1 } }),
    ];
    supersedeCheckpoint(before, "a", "b");
    // Original entry still HEAD.
    expect(before[0]?.headPointer).toBe(true);
    expect(before).toHaveLength(1);
  });

  it("throws CheckpointNotFoundError when restoreId missing", () => {
    const before: readonly Checkpoint[] = [cp({ id: "a", headPointer: true })];
    expect(() => supersedeCheckpoint(before, "missing", "b")).toThrowError(
      CheckpointNotFoundError,
    );
  });

  it("throws on empty restoreId", () => {
    expect(() => supersedeCheckpoint([], "", "b")).toThrowError(CheckpointNotFoundError);
  });

  it("throws CheckpointIdCollisionError when newId already exists", () => {
    const before: readonly Checkpoint[] = [
      cp({ id: "a", headPointer: true }),
      cp({ id: "b" }),
    ];
    expect(() => supersedeCheckpoint(before, "a", "b")).toThrowError(
      CheckpointIdCollisionError,
    );
  });

  it("throws on empty newId", () => {
    const before: readonly Checkpoint[] = [cp({ id: "a", headPointer: true })];
    expect(() => supersedeCheckpoint(before, "a", "")).toThrowError(
      CheckpointIdCollisionError,
    );
  });

  it("supports multiple consecutive supersedes (rollback chain)", () => {
    const initial: readonly Checkpoint[] = [
      cp({ id: "v1", createdAt: 1, payload: "a" }),
      cp({ id: "v2", createdAt: 2, headPointer: true, payload: "b" }),
    ];
    const r1 = supersedeCheckpoint(initial, "v1", "v3", { now: 3 });
    const r2 = supersedeCheckpoint(r1.checkpoints, "v2", "v4", { now: 4 });
    expect(r2.newHead.id).toBe("v4");
    expect(r2.newHead.payload).toBe("b");
    // v3 used to be HEAD but no longer.
    const v3 = r2.checkpoints.find((c) => c.id === "v3");
    expect(v3?.headPointer).toBe(false);
  });
});

describe("currentHead / isSingleHead", () => {
  it("currentHead returns the entry with headPointer=true", () => {
    const arr = [cp({ id: "a", headPointer: true })];
    expect(currentHead(arr)?.id).toBe("a");
  });

  it("currentHead returns undefined when none is HEAD", () => {
    expect(currentHead([cp({ id: "a" })])).toBeUndefined();
  });

  it("isSingleHead is true after supersede", () => {
    const before: readonly Checkpoint[] = [
      cp({ id: "a", headPointer: true }),
      cp({ id: "b", createdAt: 100 }),
    ];
    const r = supersedeCheckpoint(before, "b", "c");
    expect(isSingleHead(r.checkpoints)).toBe(true);
  });

  it("isSingleHead is false on empty / multiple-head input", () => {
    expect(isSingleHead([])).toBe(false);
    expect(
      isSingleHead([cp({ id: "a", headPointer: true }), cp({ id: "b", headPointer: true })]),
    ).toBe(false);
  });
});

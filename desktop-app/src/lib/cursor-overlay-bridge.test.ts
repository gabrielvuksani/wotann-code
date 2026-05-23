import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  selectActiveSessionIds,
  sessionIdsEqual,
  emitOverlaySessions,
  pushFleetToOverlay,
  type CursorOverlaySource,
} from "./cursor-overlay-bridge";

const RUNNING = (id: string): CursorOverlaySource => ({ id, status: "running" });
const QUEUED  = (id: string): CursorOverlaySource => ({ id, status: "queued" });
const PAUSED  = (id: string): CursorOverlaySource => ({ id, status: "paused" });
const DONE    = (id: string): CursorOverlaySource => ({ id, status: "completed" });
const FAIL    = (id: string): CursorOverlaySource => ({ id, status: "failed" });

describe("selectActiveSessionIds", () => {
  it("returns only running sessions", () => {
    const ids = selectActiveSessionIds([
      RUNNING("a"),
      QUEUED("b"),
      RUNNING("c"),
      PAUSED("d"),
      DONE("e"),
      FAIL("f"),
    ]);
    expect([...ids]).toEqual(["a", "c"]);
  });

  it("returns empty for empty input", () => {
    expect([...selectActiveSessionIds([])]).toEqual([]);
  });

  it("returns empty when nothing is running", () => {
    expect([...selectActiveSessionIds([QUEUED("a"), DONE("b")])]).toEqual([]);
  });

  it("preserves order", () => {
    const ids = selectActiveSessionIds([
      RUNNING("z"),
      RUNNING("a"),
      RUNNING("m"),
    ]);
    expect([...ids]).toEqual(["z", "a", "m"]);
  });

  it("drops empty id strings", () => {
    const ids = selectActiveSessionIds([
      { id: "", status: "running" },
      RUNNING("ok"),
    ]);
    expect([...ids]).toEqual(["ok"]);
  });

  it("returns a frozen array", () => {
    const ids = selectActiveSessionIds([RUNNING("a")]);
    expect(Object.isFrozen(ids)).toBe(true);
  });
});

describe("sessionIdsEqual", () => {
  it("returns true for identical arrays", () => {
    expect(sessionIdsEqual(["a", "b"], ["a", "b"])).toBe(true);
  });

  it("returns true for same reference", () => {
    const arr = ["a", "b"];
    expect(sessionIdsEqual(arr, arr)).toBe(true);
  });

  it("returns false for different lengths", () => {
    expect(sessionIdsEqual(["a"], ["a", "b"])).toBe(false);
  });

  it("returns false for different content same length", () => {
    expect(sessionIdsEqual(["a", "b"], ["a", "c"])).toBe(false);
  });

  it("returns false for different order", () => {
    expect(sessionIdsEqual(["a", "b"], ["b", "a"])).toBe(false);
  });

  it("returns true for both empty", () => {
    expect(sessionIdsEqual([], [])).toBe(true);
  });
});

describe("emitOverlaySessions", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("returns false when Tauri event API is unavailable", async () => {
    // No Tauri runtime in jsdom/node → skip dynamic import and return false.
    const result = await emitOverlaySessions(["a", "b"]);
    expect(result).toBe(false);
  });
});

describe("pushFleetToOverlay", () => {
  it("returns the session IDs that would be pushed", async () => {
    const result = await pushFleetToOverlay([
      RUNNING("a"),
      QUEUED("b"),
      RUNNING("c"),
    ]);
    expect([...result]).toEqual(["a", "c"]);
  });

  it("returns empty when no agents are running", async () => {
    const result = await pushFleetToOverlay([QUEUED("a"), DONE("b")]);
    expect([...result]).toEqual([]);
  });

  it("does not throw when Tauri API is missing", async () => {
    await expect(pushFleetToOverlay([RUNNING("a")])).resolves.toBeDefined();
  });
});

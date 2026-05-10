/**
 * Tests for src/computer-use/action-repertoire.ts.
 *
 * Verifies the schema validator covers every union variant + rejects
 * malformed inputs without throwing.
 */
import { describe, expect, it } from "vitest";
import {
  allAtomicActionTypes,
  type AtomicAction,
  validateAction,
} from "../../src/computer-use/action-repertoire.js";

describe("action-repertoire", () => {
  it("enumerates exactly the AtomicAction union variants", () => {
    expect(allAtomicActionTypes).toHaveLength(14);
    expect(allAtomicActionTypes).toContain("click");
    expect(allAtomicActionTypes).toContain("screenshot");
    expect(allAtomicActionTypes).toContain("take_screenshot");
    expect(allAtomicActionTypes).toContain("cursor_position");
    expect(allAtomicActionTypes).toContain("screen_size");
    expect(allAtomicActionTypes).toContain("zoom");
  });

  it("validates zoom action with region", () => {
    const r = validateAction({
      type: "zoom",
      region: { x: 100, y: 50, w: 200, h: 100 },
    });
    expect(r.ok).toBe(true);
  });

  it("rejects zoom without region", () => {
    const r = validateAction({ type: "zoom" });
    expect(r.ok).toBe(false);
  });

  it("rejects zoom with non-positive region size", () => {
    const r = validateAction({
      type: "zoom",
      region: { x: 0, y: 0, w: 0, h: 100 },
    });
    expect(r.ok).toBe(false);
  });

  it("validates a click action with at + modifiers", () => {
    const r = validateAction({ type: "click", at: { x: 10, y: 20 }, modifiers: ["shift"] });
    expect(r.ok).toBe(true);
  });

  it("rejects click without at", () => {
    const r = validateAction({ type: "click" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("at");
  });

  it("rejects unknown modifier", () => {
    const r = validateAction({
      type: "click",
      at: { x: 1, y: 2 },
      modifiers: ["middle-mouse"],
    });
    expect(r.ok).toBe(false);
  });

  it("validates type with text", () => {
    const r = validateAction({ type: "type", text: "hello" });
    expect(r.ok).toBe(true);
  });

  it("rejects type without text string", () => {
    expect(validateAction({ type: "type" }).ok).toBe(false);
    expect(validateAction({ type: "type", text: 7 }).ok).toBe(false);
  });

  it("validates key with non-empty string array", () => {
    const r = validateAction({ type: "key", keys: ["ctrl", "s"] });
    expect(r.ok).toBe(true);
  });

  it("rejects key with empty array", () => {
    expect(validateAction({ type: "key", keys: [] }).ok).toBe(false);
  });

  it("validates scroll with all required fields", () => {
    const r = validateAction({
      type: "scroll",
      at: { x: 0, y: 0 },
      direction: "down",
      amount: 3,
    });
    expect(r.ok).toBe(true);
  });

  it("rejects scroll with invalid direction", () => {
    const r = validateAction({ type: "scroll", at: { x: 0, y: 0 }, direction: "diagonal", amount: 1 });
    expect(r.ok).toBe(false);
  });

  it("validates drag with ≥2 points and rejects 1-point drag", () => {
    expect(
      validateAction({
        type: "drag",
        path: [
          { x: 0, y: 0 },
          { x: 5, y: 5 },
        ],
      }).ok
    ).toBe(true);
    expect(validateAction({ type: "drag", path: [{ x: 0, y: 0 }] }).ok).toBe(false);
  });

  it("validates wait with non-negative ms", () => {
    expect(validateAction({ type: "wait", ms: 100 }).ok).toBe(true);
    expect(validateAction({ type: "wait", ms: -5 }).ok).toBe(false);
    expect(validateAction({ type: "wait", ms: Number.POSITIVE_INFINITY }).ok).toBe(false);
  });

  it("validates take_screenshot with optional region", () => {
    expect(validateAction({ type: "take_screenshot" }).ok).toBe(true);
    expect(
      validateAction({
        type: "take_screenshot",
        region: { x: 0, y: 0, w: 10, h: 10 },
      }).ok
    ).toBe(true);
    expect(
      validateAction({
        type: "take_screenshot",
        region: { x: 0, y: 0, w: 0, h: 10 },
      }).ok
    ).toBe(false);
  });

  it("rejects unknown action type without throwing", () => {
    const r = validateAction({ type: "teleport" });
    expect(r.ok).toBe(false);
  });

  it("rejects non-object inputs without throwing", () => {
    expect(validateAction(null).ok).toBe(false);
    expect(validateAction("hi").ok).toBe(false);
    expect(validateAction(undefined).ok).toBe(false);
  });

  it("narrows the AtomicAction union on success", () => {
    const r = validateAction({ type: "screenshot" });
    if (r.ok) {
      const a: AtomicAction = r.action;
      expect(a.type).toBe("screenshot");
    }
  });
});

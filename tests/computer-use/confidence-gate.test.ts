/**
 * Tests for src/computer-use/confidence-gate.ts.
 *
 * Verifies the deterministic gate function:
 *   - read-only above threshold → execute
 *   - low confidence → abort
 *   - mid-band → ask-user with prompt
 *   - destructive always asks user even at confidence 1.0
 *   - clampConfidence handles NaN/negative/over-1
 *   - inferSensitivity covers all known action types
 */
import { describe, expect, it } from "vitest";
import {
  buildPrompt,
  clampConfidence,
  DEFAULT_GATE_CONFIG,
  gateAction,
  inferSensitivity,
} from "../../src/computer-use/confidence-gate.js";

describe("confidence-gate", () => {
  it("clamps confidence to [0, 1] including NaN", () => {
    expect(clampConfidence(0.5)).toBe(0.5);
    expect(clampConfidence(-1)).toBe(0);
    expect(clampConfidence(2)).toBe(1);
    expect(clampConfidence(Number.NaN)).toBe(0);
    expect(clampConfidence("hi")).toBe(0);
    expect(clampConfidence(null)).toBe(0);
  });

  it("executes high-confidence read-only actions", () => {
    const r = gateAction({ type: "screenshot", sensitivity: "read-only" }, 0.9);
    expect(r.verdict).toBe("execute");
  });

  it("aborts very-low confidence actions", () => {
    const r = gateAction({ type: "click", sensitivity: "input" }, 0.05);
    expect(r.verdict).toBe("abort");
  });

  it("asks user for mid-band confidence", () => {
    const r = gateAction({ type: "click", sensitivity: "input" }, 0.6);
    expect(r.verdict).toBe("ask-user");
    if (r.verdict === "ask-user") {
      expect(r.prompt).toContain("click");
      expect(r.prompt).toContain("60%");
    }
  });

  it("ALWAYS asks user for destructive actions, even at 1.0", () => {
    const r = gateAction({ type: "rm-rf", sensitivity: "destructive" }, 1.0);
    expect(r.verdict).toBe("ask-user");
  });

  it("aborts destructive at very-low confidence (still safe)", () => {
    const r = gateAction({ type: "rm-rf", sensitivity: "destructive" }, 0.1);
    expect(r.verdict).toBe("abort");
  });

  it("buildPrompt formats action type + percentage", () => {
    const p = buildPrompt({ type: "click", sensitivity: "input" }, 0.42);
    expect(p).toBe("Confirm click (input, 42% confidence)?");
  });

  it("inferSensitivity classifies known action types", () => {
    expect(inferSensitivity("screenshot")).toBe("read-only");
    expect(inferSensitivity("scroll")).toBe("read-only");
    expect(inferSensitivity("type")).toBe("input");
    expect(inferSensitivity("right_click")).toBe("input");
    expect(inferSensitivity("unknown_action")).toBe("input");
  });

  it("respects custom config — destructive without forced confirm", () => {
    const cfg = {
      ...DEFAULT_GATE_CONFIG,
      destructiveAlwaysConfirm: false,
      thresholds: {
        ...DEFAULT_GATE_CONFIG.thresholds,
        destructive: { executeAbove: 0.95, abortBelow: 0.5 },
      },
    };
    const r = gateAction({ type: "rm", sensitivity: "destructive" }, 0.99, cfg);
    expect(r.verdict).toBe("execute");
  });
});

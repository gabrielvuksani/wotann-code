import { describe, expect, it, vi } from "vitest";

import {
  buildObservationFrame,
  desktopActionFromComputerAction,
  executeComputerAction,
  normalizeComputerAction,
  validateComputerAction,
} from "../../src/computer-use/driver-contract.js";
import { classifyComputerUseSink } from "../../src/security/taint-sink-gate.js";

describe("computer driver contract", () => {
  it("normalizes OpenAI/Anthropic-style click actions into desktop routes", () => {
    const normalized = normalizeComputerAction({
      action: "double_click",
      params: { x: 42, y: 84, button: "left" },
    });

    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(normalized.action).toMatchObject({ type: "double_click", x: 42, y: 84 });
      expect(normalized.route).toEqual({
        action: "click",
        params: { x: "42", y: "84", button: "left", clicks: "2" },
      });
    }
  });

  it("rejects impossible coordinates before OS execution", () => {
    const normalized = normalizeComputerAction({
      action: "click",
      params: { x: Number.NaN, y: 10 },
    });

    expect(normalized).toEqual({
      ok: false,
      error: "click coordinates must be finite",
    });
  });

  it("validates display bounds when display metadata is available", () => {
    const problems = validateComputerAction(
      { type: "move", x: 3000, y: 10 },
      {
        width: 1920,
        height: 1080,
        scaleFactor: 1,
        displayId: "primary",
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        sourceCoordinateSpace: "global",
      },
    );

    expect(problems).toContain("move.x exceeds display width");
  });

  it("builds observation frames with display and screenshot metadata", () => {
    const frame = buildObservationFrame({
      screenshot: { path: "/tmp/screen.png", width: 1440, height: 900, format: "png" },
      image: "ZmFrZQ==",
      environment: "macos",
      sequence: 7,
      now: () => 123,
    });

    expect(frame).toMatchObject({
      sequence: 7,
      environment: "macos",
      timestamp: 123,
      display: {
        width: 1440,
        height: 900,
        scaleFactor: 1,
        displayId: "primary",
      },
      screenshot: {
        path: "/tmp/screen.png",
        image: "ZmFrZQ==",
        format: "png",
        width: 1440,
        height: 900,
      },
    });
  });

  it("executes normalized actions through an injected desktop driver", async () => {
    const executeDesktopAction = vi.fn(() => ({ success: true, output: "clicked" }));
    const result = await executeComputerAction({
      action: { type: "click", x: 10, y: 20 },
      executeDesktopAction,
      now: () => 100,
    });

    expect(executeDesktopAction).toHaveBeenCalledWith({
      action: "click",
      params: { x: "10", y: "20" },
    });
    expect(result).toMatchObject({
      ok: true,
      output: "clicked",
      changed: true,
      durationMs: 0,
    });
  });

  it("keeps wait as a provider-neutral action without a desktop route", async () => {
    const executeDesktopAction = vi.fn();
    const result = await executeComputerAction({
      action: { type: "wait", ms: 5 },
      executeDesktopAction,
      sleep: async () => undefined,
      now: () => 100,
    });

    expect(desktopActionFromComputerAction({ type: "wait", ms: 5 })).toBeNull();
    expect(executeDesktopAction).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
  });

  it("classifies value-carrying GUI actions as external sinks", () => {
    expect(classifyComputerUseSink({ type: "type", text: "copied-ocr-target-42" })).toBe(
      "external-communication",
    );
    expect(classifyComputerUseSink({ type: "clipboard", operation: "set", text: "secret" })).toBe(
      "external-communication",
    );
    expect(classifyComputerUseSink({ type: "click", x: 10, y: 20 })).toBe("gui-mutation");
    expect(classifyComputerUseSink({ type: "screenshot" })).toBe("read-only");
    expect(classifyComputerUseSink({ type: "open_url", url: "https://example.com" })).toBe(
      "external-communication",
    );
  });
});

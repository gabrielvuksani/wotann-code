import { describe, it, expect } from "vitest";
import {
  detectPlatform,
  detectAvailableTools,
  listDesktopActions,
  executeDesktopAction,
} from "../../src/computer-use/platform-bindings.js";

describe("Computer Use Platform Bindings", () => {
  it("detects platform as darwin or linux", () => {
    const p = detectPlatform();
    expect(["darwin", "linux", "win32", "unknown"]).toContain(p);
  });

  it("discovers available tools", () => {
    const tools = detectAvailableTools();
    expect(Array.isArray(tools)).toBe(true);
    // On macOS, osascript should always be available
    if (detectPlatform() === "darwin") {
      expect(tools).toContain("osascript");
    }
  });

  it("lists desktop actions", () => {
    const actions = listDesktopActions();
    expect(actions).toContain("open-url");
    expect(actions).toContain("open-path");
    expect(actions).toContain("click");
    expect(actions).toContain("move");
    expect(actions).toContain("drag");
    expect(actions).toContain("scroll");
    expect(actions).toContain("key");
    expect(actions).toContain("type");
    expect(actions).toContain("screenshot");
    expect(actions).toContain("screen-size");
    expect(actions).toContain("get-clipboard");
    expect(actions).toContain("set-clipboard");
    expect(actions).toContain("get-active-window");
  });

  it("executes get-active-window action", () => {
    const result = executeDesktopAction({
      action: "get-active-window",
      params: {},
    });
    expect(result).not.toBeNull();
    // May or may not succeed depending on environment
    expect(typeof result?.success).toBe("boolean");
  });

  it("returns null for unknown action", () => {
    const result = executeDesktopAction({
      action: "nonexistent-action",
      params: {},
    });
    expect(result).toBeNull();
  });

  it("get-clipboard returns a result", () => {
    const result = executeDesktopAction({ action: "get-clipboard", params: {} });
    expect(result).not.toBeNull();
    expect(typeof result?.success).toBe("boolean");
  });

  it("rejects open-path without a path before invoking the platform opener", () => {
    const result = executeDesktopAction({ action: "open-path", params: { path: "" } });
    expect(result).toEqual({ success: false, output: "Path is required" });
  });

  it("rejects click without numeric coordinates before invoking pointer control", () => {
    const result = executeDesktopAction({ action: "click", params: { x: "", y: "nope" } });
    expect(result).toEqual({ success: false, output: "Valid x and y coordinates are required" });
  });

  it("rejects type without text before invoking keyboard control", () => {
    const result = executeDesktopAction({ action: "type", params: { text: "" } });
    expect(result).toEqual({ success: false, output: "Text is required" });
  });

  it("rejects move without numeric coordinates before invoking pointer control", () => {
    const result = executeDesktopAction({ action: "move", params: { x: "", y: "nope" } });
    expect(result).toEqual({ success: false, output: "Valid x and y coordinates are required" });
  });

  it("rejects drag without numeric endpoints before invoking pointer control", () => {
    const result = executeDesktopAction({
      action: "drag",
      params: { x: "1", y: "2", endX: "", endY: "nope" },
    });
    expect(result).toEqual({
      success: false,
      output: "Valid x, y, endX, and endY coordinates are required",
    });
  });

  it("rejects key without a key name before invoking keyboard control", () => {
    const result = executeDesktopAction({ action: "key", params: { key: "" } });
    expect(result).toEqual({ success: false, output: "Key is required" });
  });
});

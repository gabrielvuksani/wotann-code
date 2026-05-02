/**
 * Tests for src/browser/atomic-actions.ts.
 *
 * Verifies the seven action variants + dispatcher:
 *   - Each action variant routes to the corresponding driver method
 *   - Validation rejects empty selectors / invalid URLs / negative pixels
 *     BEFORE invoking the driver
 *   - Driver throws are folded into ok=false (no caller try/catch needed)
 *   - DriverEffect screenshot/dom/text fields surface into ok=true result
 *   - runAtomicSequence halts on first failure
 *   - allBrowserActionTypes enumerator covers every union variant
 */
import { describe, expect, it, vi } from "vitest";
import {
  type AtomicActionDriver,
  allBrowserActionTypes,
  type BrowserAction,
  type DriverEffect,
  runAtomicAction,
  runAtomicSequence,
} from "../../src/browser/atomic-actions.js";

function makeDriver(overrides: Partial<AtomicActionDriver> = {}): AtomicActionDriver {
  const noEffect: DriverEffect = {};
  return {
    clickElement: vi.fn().mockResolvedValue(noEffect),
    inputText: vi.fn().mockResolvedValue(noEffect),
    scroll: vi.fn().mockResolvedValue(noEffect),
    hover: vi.fn().mockResolvedValue(noEffect),
    submit: vi.fn().mockResolvedValue(noEffect),
    navigate: vi.fn().mockResolvedValue(noEffect),
    extractText: vi.fn().mockResolvedValue(noEffect),
    ...overrides,
  };
}

describe("runAtomicAction routing", () => {
  it("click_element routes to driver.clickElement", async () => {
    const driver = makeDriver();
    const r = await runAtomicAction(driver, {
      type: "click_element",
      selector: "#btn",
    });
    expect(r.ok).toBe(true);
    expect(driver.clickElement).toHaveBeenCalledWith("#btn");
  });

  it("input_text routes with clear flag default false", async () => {
    const driver = makeDriver();
    await runAtomicAction(driver, {
      type: "input_text",
      selector: "#in",
      text: "hi",
    });
    expect(driver.inputText).toHaveBeenCalledWith("#in", "hi", false);
  });

  it("input_text honors explicit clear=true", async () => {
    const driver = makeDriver();
    await runAtomicAction(driver, {
      type: "input_text",
      selector: "#in",
      text: "hi",
      clear: true,
    });
    expect(driver.inputText).toHaveBeenCalledWith("#in", "hi", true);
  });

  it("scroll routes with direction + pixels", async () => {
    const driver = makeDriver();
    await runAtomicAction(driver, {
      type: "scroll",
      direction: "down",
      pixels: 200,
    });
    expect(driver.scroll).toHaveBeenCalledWith("down", 200);
  });

  it("hover, submit, navigate, extract_text route correctly", async () => {
    const driver = makeDriver();
    await runAtomicAction(driver, { type: "hover", selector: ".x" });
    await runAtomicAction(driver, { type: "submit", selector: "form" });
    await runAtomicAction(driver, { type: "navigate", url: "https://x.com" });
    await runAtomicAction(driver, { type: "extract_text", selector: ".body" });
    expect(driver.hover).toHaveBeenCalledWith(".x");
    expect(driver.submit).toHaveBeenCalledWith("form");
    expect(driver.navigate).toHaveBeenCalledWith("https://x.com");
    expect(driver.extractText).toHaveBeenCalledWith(".body");
  });
});

describe("runAtomicAction validation", () => {
  it("rejects empty selector for click_element", async () => {
    const driver = makeDriver();
    const r = await runAtomicAction(driver, {
      type: "click_element",
      selector: "   ",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("click_element:empty-selector");
    expect(driver.clickElement).not.toHaveBeenCalled();
  });

  it("rejects empty selector for input_text", async () => {
    const driver = makeDriver();
    const r = await runAtomicAction(driver, {
      type: "input_text",
      selector: "",
      text: "hi",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("input_text:empty-selector");
  });

  it("rejects invalid URL for navigate", async () => {
    const driver = makeDriver();
    const r = await runAtomicAction(driver, { type: "navigate", url: "not-a-url" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("navigate:invalid-url");
    expect(driver.navigate).not.toHaveBeenCalled();
  });

  it("rejects file:// protocol for navigate", async () => {
    const r = await runAtomicAction(makeDriver(), {
      type: "navigate",
      url: "file:///etc/passwd",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("invalid-protocol");
  });

  it("rejects negative pixels for scroll", async () => {
    const r = await runAtomicAction(makeDriver(), {
      type: "scroll",
      direction: "down",
      pixels: -5,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("scroll:negative-pixels");
  });
});

describe("runAtomicAction error handling", () => {
  it("folds driver throws into ok=false", async () => {
    const driver = makeDriver({
      clickElement: vi.fn().mockRejectedValue(new Error("element-not-found")),
    });
    const r = await runAtomicAction(driver, {
      type: "click_element",
      selector: "#btn",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("driver-error:element-not-found");
  });

  it("surfaces screenshot/dom/text from DriverEffect", async () => {
    const driver = makeDriver({
      extractText: vi.fn().mockResolvedValue({
        screenshot: "data:image/png;base64,abc",
        dom: "<p>hi</p>",
        text: "hi",
      }),
    });
    const r = await runAtomicAction(driver, { type: "extract_text" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.screenshot).toBe("data:image/png;base64,abc");
      expect(r.dom).toBe("<p>hi</p>");
      expect(r.text).toBe("hi");
    }
  });
});

describe("runAtomicSequence", () => {
  it("runs all actions on happy path", async () => {
    const driver = makeDriver();
    const actions: readonly BrowserAction[] = [
      { type: "navigate", url: "https://x.com" },
      { type: "click_element", selector: "#btn" },
      { type: "extract_text" },
    ];
    const results = await runAtomicSequence(driver, actions);
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.ok)).toBe(true);
  });

  it("halts on first failure", async () => {
    const driver = makeDriver({
      clickElement: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const actions: readonly BrowserAction[] = [
      { type: "navigate", url: "https://x.com" },
      { type: "click_element", selector: "#btn" },
      { type: "extract_text" },
    ];
    const results = await runAtomicSequence(driver, actions);
    expect(results).toHaveLength(2);
    expect(results[0]?.ok).toBe(true);
    expect(results[1]?.ok).toBe(false);
    expect(driver.extractText).not.toHaveBeenCalled();
  });
});

describe("allBrowserActionTypes enumerator", () => {
  it("includes all 7 action types", () => {
    expect(new Set(allBrowserActionTypes)).toEqual(
      new Set([
        "click_element",
        "input_text",
        "scroll",
        "hover",
        "submit",
        "navigate",
        "extract_text",
      ]),
    );
  });
});

import { describe, it, expect } from "vitest";
import {
  actionTerminatesSequence,
  actionAppliesToUrl,
  type BrowserAction,
} from "../../src/browser/atomic-actions.js";

describe("actionTerminatesSequence", () => {
  it("navigate always terminates", () => {
    const action: BrowserAction = { type: "navigate", url: "https://example.com" };
    expect(actionTerminatesSequence(action)).toBe(true);
  });

  it("submit always terminates", () => {
    const action: BrowserAction = { type: "submit", selector: "form" };
    expect(actionTerminatesSequence(action)).toBe(true);
  });

  it("click does not terminate by default", () => {
    const action: BrowserAction = { type: "click_element", selector: "#btn" };
    expect(actionTerminatesSequence(action)).toBe(false);
  });

  it("click can opt into termination via terminatesSequence:true override", () => {
    const action = {
      type: "click_element",
      selector: "a.nav-link",
      terminatesSequence: true,
    } as BrowserAction;
    expect(actionTerminatesSequence(action)).toBe(true);
  });

  it("scroll/hover/extract never terminate", () => {
    expect(actionTerminatesSequence({ type: "scroll", direction: "down" })).toBe(false);
    expect(actionTerminatesSequence({ type: "hover", selector: ".btn" })).toBe(false);
    expect(actionTerminatesSequence({ type: "extract_text" })).toBe(false);
  });
});

describe("actionAppliesToUrl", () => {
  it("returns true when no domainGlobs declared (default scope = all)", () => {
    const action: BrowserAction = { type: "click_element", selector: "#x" };
    expect(actionAppliesToUrl(action, "https://example.com/path")).toBe(true);
  });

  it("matches exact host", () => {
    const action = {
      type: "click_element",
      selector: "#x",
      domainGlobs: ["github.com"],
    } as BrowserAction;
    expect(actionAppliesToUrl(action, "https://github.com/foo")).toBe(true);
    expect(actionAppliesToUrl(action, "https://api.github.com/foo")).toBe(false);
  });

  it("matches subdomain via *.host glob", () => {
    const action = {
      type: "click_element",
      selector: "#x",
      domainGlobs: ["*.github.com"],
    } as BrowserAction;
    expect(actionAppliesToUrl(action, "https://api.github.com/foo")).toBe(true);
    expect(actionAppliesToUrl(action, "https://example.com")).toBe(false);
  });

  it("returns false on unparseable URL", () => {
    const action = {
      type: "click_element",
      selector: "#x",
      domainGlobs: ["github.com"],
    } as BrowserAction;
    expect(actionAppliesToUrl(action, "not-a-url")).toBe(false);
  });

  it("multiple globs — any match wins", () => {
    const action = {
      type: "click_element",
      selector: "#x",
      domainGlobs: ["github.com", "*.example.com"],
    } as BrowserAction;
    expect(actionAppliesToUrl(action, "https://api.example.com")).toBe(true);
    expect(actionAppliesToUrl(action, "https://github.com")).toBe(true);
    expect(actionAppliesToUrl(action, "https://gitlab.com")).toBe(false);
  });
});

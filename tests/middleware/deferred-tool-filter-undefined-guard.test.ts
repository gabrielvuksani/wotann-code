/**
 * Regression test for bug 2026-05-16:
 *   `npx wotann` users hit `Cannot read properties of undefined
 *   (reading 'toLowerCase')` when sending the first message.
 *
 * Root cause: `MiddlewareContext.userMessage` is typed `string` but
 * arrives as undefined in some runtime paths (tool-only continuation
 * turns, deep-link prompts). The deferred-tool-filter middleware's
 * `matchKeywords()` called `userText.toLowerCase()` without a guard,
 * crashing the entire turn at middleware-before time.
 *
 * Fix: defensive coercion in `matchKeywords` + `applyKeywordTriggers`
 * to accept `string | undefined | null` and short-circuit safely.
 *
 * This test pins the contract so the guard cannot regress.
 */
import { describe, it, expect } from "vitest";
import {
  DeferredToolRegistry,
  DeferredToolFilterMiddleware,
} from "../../src/middleware/deferred-tool-filter.js";

describe("deferred-tool-filter undefined-input guards (regression 2026-05-16)", () => {
  it("matchKeywords returns [] for undefined userText (no crash)", () => {
    const registry = DeferredToolRegistry.fromEntries([
      { name: "vision", keywords: ["image", "screenshot"], alwaysActive: false },
    ]);
    // The cast `as unknown as string` mirrors the unsound runtime path:
    // production callers were passing undefined through a `string`-typed
    // boundary. The guard should accept it without throwing.
    expect(() => registry.matchKeywords(undefined as unknown as string)).not.toThrow();
    expect(registry.matchKeywords(undefined as unknown as string)).toEqual([]);
  });

  it("matchKeywords returns [] for null userText (no crash)", () => {
    const registry = DeferredToolRegistry.fromEntries([
      { name: "vision", keywords: ["image"], alwaysActive: false },
    ]);
    expect(() => registry.matchKeywords(null as unknown as string)).not.toThrow();
    expect(registry.matchKeywords(null as unknown as string)).toEqual([]);
  });

  it("matchKeywords still matches real text when present", () => {
    const registry = DeferredToolRegistry.fromEntries([
      { name: "vision", keywords: ["image", "screenshot"], alwaysActive: false },
    ]);
    expect(registry.matchKeywords("Take a screenshot")).toEqual(["vision"]);
    expect(registry.matchKeywords("Take a SCREENSHOT")).toEqual(["vision"]);
  });

  it("applyKeywordTriggers handles undefined without crashing", () => {
    const mw = new DeferredToolFilterMiddleware({
      initialEntries: [{ name: "vision", keywords: ["image"], alwaysActive: false }],
      autoEnableOnKeywords: true,
    });
    expect(() => mw.applyKeywordTriggers(undefined as unknown as string)).not.toThrow();
    expect(mw.applyKeywordTriggers(undefined as unknown as string)).toEqual([]);
  });

  it("applyKeywordTriggers handles empty string as no-op", () => {
    const mw = new DeferredToolFilterMiddleware({
      initialEntries: [{ name: "vision", keywords: ["image"], alwaysActive: false }],
      autoEnableOnKeywords: true,
    });
    expect(mw.applyKeywordTriggers("")).toEqual([]);
  });
});

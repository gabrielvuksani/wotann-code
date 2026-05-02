import { describe, it, expect } from "vitest";

import {
  makeBudget,
  pctElapsed,
  shouldFork,
  expired,
  remainingMs,
  replitDefaultBudget,
} from "../../src/orchestration/wall-clock-budget.js";

describe("wall-clock-budget (orchestration)", () => {
  it("makeBudget rejects non-positive capMs", () => {
    expect(() => makeBudget(0, 0)).toThrow();
    expect(() => makeBudget(0, -1)).toThrow();
    expect(() => makeBudget(0, Number.POSITIVE_INFINITY)).toThrow();
  });

  it("makeBudget rejects out-of-range forkAtPct", () => {
    expect(() => makeBudget(0, 1_000, 0)).toThrow();
    expect(() => makeBudget(0, 1_000, 1.5)).toThrow();
    expect(() => makeBudget(0, 1_000, -0.1)).toThrow();
  });

  it("pctElapsed clamps to 0 for skewed clocks", () => {
    const b = makeBudget(1_000, 10_000);
    expect(pctElapsed(b, 500)).toBe(0);
    expect(pctElapsed(b, 1_000)).toBe(0);
  });

  it("pctElapsed scales linearly with elapsed time", () => {
    const b = makeBudget(0, 10_000);
    expect(pctElapsed(b, 5_000)).toBeCloseTo(0.5);
    expect(pctElapsed(b, 9_999)).toBeCloseTo(0.9999);
  });

  it("shouldFork is true between forkAtPct and 100%", () => {
    const b = makeBudget(0, 10_000, 0.85);
    expect(shouldFork(b, 8_400)).toBe(false);
    expect(shouldFork(b, 8_500)).toBe(true);
    expect(shouldFork(b, 9_500)).toBe(true);
    // Once expired, shouldFork is false (we stop, not fork-and-continue).
    expect(shouldFork(b, 10_000)).toBe(false);
    expect(shouldFork(b, 10_500)).toBe(false);
  });

  it("expired flips at exactly capMs", () => {
    const b = makeBudget(0, 1_000);
    expect(expired(b, 999)).toBe(false);
    expect(expired(b, 1_000)).toBe(true);
    expect(expired(b, 1_500)).toBe(true);
  });

  it("remainingMs goes negative after the cap", () => {
    const b = makeBudget(0, 1_000);
    expect(remainingMs(b, 0)).toBe(1_000);
    expect(remainingMs(b, 500)).toBe(500);
    expect(remainingMs(b, 1_500)).toBe(-500);
  });

  it("replitDefaultBudget caps at 200 minutes and forks at 85%", () => {
    const b = replitDefaultBudget(1_000);
    expect(b.startedAt).toBe(1_000);
    expect(b.capMs).toBe(200 * 60_000);
    expect(b.forkAtPct).toBe(0.85);
  });

  it("budget objects are frozen", () => {
    const b = makeBudget(0, 1_000);
    expect(Object.isFrozen(b)).toBe(true);
  });
});

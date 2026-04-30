import { describe, it, expect } from "vitest";
import {
  resolveCompanionPort,
  COMPANION_PORT_RANGE,
} from "../../src/daemon/port-resolver.js";

describe("resolveCompanionPort", () => {
  it("returns the env override when WOTANN_COMPANION_PORT is set", () => {
    expect(
      resolveCompanionPort("/some/cwd", { WOTANN_COMPANION_PORT: "4242" }),
    ).toBe(4242);
  });

  it("ignores invalid env override and falls through to hash", () => {
    const port = resolveCompanionPort("/some/cwd", {
      WOTANN_COMPANION_PORT: "not-a-number",
    });
    expect(port).toBeGreaterThanOrEqual(COMPANION_PORT_RANGE.start);
    expect(port).toBeLessThan(COMPANION_PORT_RANGE.end);
  });

  it("ignores out-of-range env override and falls through to hash", () => {
    const port = resolveCompanionPort("/some/cwd", {
      WOTANN_COMPANION_PORT: "999999",
    });
    expect(port).toBeGreaterThanOrEqual(COMPANION_PORT_RANGE.start);
    expect(port).toBeLessThan(COMPANION_PORT_RANGE.end);
  });

  it("returns same port for same cwd across calls (deterministic)", () => {
    const a = resolveCompanionPort("/Users/me/projects/wotann", {});
    const b = resolveCompanionPort("/Users/me/projects/wotann", {});
    expect(a).toBe(b);
  });

  it("returns different port for different cwds (low collision)", () => {
    const ports = new Set([
      resolveCompanionPort("/Users/me/wotann-main", {}),
      resolveCompanionPort("/Users/me/wotann-feature-1", {}),
      resolveCompanionPort("/Users/me/wotann-feature-2", {}),
      resolveCompanionPort("/Users/me/wotann-feature-3", {}),
      resolveCompanionPort("/Users/me/wotann-feature-4", {}),
    ]);
    // 5 paths → expect at least 4 distinct ports (allow at most one
    // collision in a 100-port window, the birthday-bound is 13).
    expect(ports.size).toBeGreaterThanOrEqual(4);
  });

  it("returns ports inside the documented range", () => {
    for (let i = 0; i < 50; i++) {
      const port = resolveCompanionPort(`/test/path/${i}`, {});
      expect(port).toBeGreaterThanOrEqual(COMPANION_PORT_RANGE.start);
      expect(port).toBeLessThan(COMPANION_PORT_RANGE.end);
    }
  });

  it("falls back to PORT_RANGE_START on empty cwd", () => {
    expect(resolveCompanionPort("", {})).toBe(COMPANION_PORT_RANGE.start);
  });

  it("trims whitespace from env value", () => {
    expect(
      resolveCompanionPort("/some/cwd", { WOTANN_COMPANION_PORT: "  5000  " }),
    ).toBe(5000);
  });
});

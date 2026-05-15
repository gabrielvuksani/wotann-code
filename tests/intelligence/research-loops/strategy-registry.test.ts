import { describe, it, expect } from "vitest";
import {
  RESEARCH_STRATEGIES,
  STRATEGY_NAMES,
  getStrategy,
  isKnownStrategy,
  listStrategies,
} from "../../../src/intelligence/research-loops/strategy-registry.js";

describe("strategy-registry", () => {
  it("declares the 4 canonical strategies", () => {
    expect(new Set(STRATEGY_NAMES)).toEqual(
      new Set([
        "langgraph-agent",
        "dual-confidence",
        "recursive-decomposition",
        "parallel-constrained",
      ]),
    );
  });

  it("RESEARCH_STRATEGIES exposes a factory for every name", () => {
    for (const name of STRATEGY_NAMES) {
      expect(RESEARCH_STRATEGIES[name]).toBeTypeOf("function");
    }
  });

  it("getStrategy returns instances of BaseResearchStrategy", () => {
    for (const name of STRATEGY_NAMES) {
      const strat = getStrategy(name);
      expect(strat).not.toBeNull();
      expect(typeof strat?.run).toBe("function");
    }
  });

  it("getStrategy returns null for unknown name", () => {
    expect(getStrategy("nonexistent-strategy")).toBeNull();
    expect(getStrategy("")).toBeNull();
  });

  it("isKnownStrategy narrows correctly", () => {
    expect(isKnownStrategy("langgraph-agent")).toBe(true);
    expect(isKnownStrategy("dual-confidence")).toBe(true);
    expect(isKnownStrategy("unknown")).toBe(false);
  });

  it("listStrategies returns a frozen list matching STRATEGY_NAMES", () => {
    const list = listStrategies();
    expect(new Set(list)).toEqual(new Set(STRATEGY_NAMES));
  });

  it("RESEARCH_STRATEGIES is frozen — registry is read-only", () => {
    expect(Object.isFrozen(RESEARCH_STRATEGIES)).toBe(true);
  });
});

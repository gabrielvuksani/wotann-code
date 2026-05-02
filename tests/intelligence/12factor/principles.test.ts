import { describe, it, expect } from "vitest";
import {
  PRINCIPLES,
  getPrinciple,
  type AgentSpec,
} from "../../../src/intelligence/12factor/principles.js";
import {
  validate,
  isCompliant,
} from "../../../src/intelligence/12factor/enforcer.js";

describe("12-factor principles catalog", () => {
  it("defines exactly 12 principles", () => {
    expect(PRINCIPLES).toHaveLength(12);
  });

  it("every principle has a unique id 1-12", () => {
    const ids = PRINCIPLES.map((p) => p.id).sort((a, b) => a - b);
    expect(ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("getPrinciple finds by id", () => {
    expect(getPrinciple(2)?.slug).toBe("own-your-prompts");
    expect(getPrinciple(99)).toBeUndefined();
  });

  it("missing fields yield 'unknown'", () => {
    const empty: AgentSpec = {};
    const report = validate(empty);
    expect(report.unknown).toBe(12);
    expect(report.passed).toBe(0);
    expect(report.violated).toBe(0);
  });
});

describe("12-factor enforcer", () => {
  it("counts passes/violations correctly", () => {
    const spec: AgentSpec = {
      ownsPrompts: true,
      toolsAreStructured: true,
      ownsContext: false,
      pauseable: true,
    };
    const report = validate(spec);
    // ownsPrompts (P2) + toolsAreStructured (P1+P4) + pauseable (P6) = 4 passes;
    // ownsContext=false fails P3 = 1 violation; rest unknown.
    expect(report.passed).toBe(4);
    expect(report.violated).toBe(1);
  });

  it("isCompliant true when no explicit violations", () => {
    expect(isCompliant({})).toBe(true);
    expect(isCompliant({ ownsPrompts: true })).toBe(true);
    expect(isCompliant({ ownsPrompts: false })).toBe(false);
  });

  it("violations array contains only violated entries", () => {
    const report = validate({ ownsContext: false, ownsPrompts: false });
    expect(report.violations.length).toBe(2);
    expect(report.violations.every((v) => v.status === "violated")).toBe(true);
  });

  it("results length always equals total", () => {
    const report = validate({ small: true });
    expect(report.results.length).toBe(report.total);
    expect(report.total).toBe(12);
  });
});
